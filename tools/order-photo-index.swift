import Foundation
import ImageIO
import Vision

struct Reference: Codable {
    let orderId: String
    let itemId: String
    let imageUrl: String
}

struct BuildRequest: Decodable {
    let references: [Reference]
    let photos: [String: String]
}

struct Snapshot: Codable {
    let version: Int
    let revision: Int
    let refreshedAt: Date
    let references: [Reference]
    let photos: [String: [Data]]
}

struct Match: Encodable {
    let orderId: String
    let itemId: String
    let imageUrl: String
    let distance: Float
}

enum IndexError: Error {
    case arguments
    case invalidImage
    case invalidIndex
}

let revision = VNGenerateImageFeaturePrintRequest().revision
let crops: [VNImageCropAndScaleOption] = [.centerCrop, .scaleFit]
let snapshotVersion = 2

func features(_ bytes: Data) throws -> [VNFeaturePrintObservation] {
    guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
          let details = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = details[kCGImagePropertyPixelWidth] as? Int,
          let height = details[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, width <= 8_000, height <= 8_000,
          width * height <= 32_000_000 else { throw IndexError.invalidImage }
    return try crops.map { crop in
        let request = VNGenerateImageFeaturePrintRequest()
        request.revision = revision
        request.imageCropAndScaleOption = crop
        try VNImageRequestHandler(data: bytes).perform([request])
        guard let feature = request.results?.first else { throw IndexError.invalidImage }
        return feature
    }
}

func archive(_ feature: VNFeaturePrintObservation) throws -> Data {
    try NSKeyedArchiver.archivedData(withRootObject: feature, requiringSecureCoding: true)
}

func unarchive(_ bytes: Data) throws -> VNFeaturePrintObservation {
    guard let print = try NSKeyedUnarchiver.unarchivedObject(ofClass: VNFeaturePrintObservation.self, from: bytes)
    else { throw IndexError.invalidIndex }
    return print
}

func snapshot(_ path: URL) throws -> Snapshot {
    let value = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: path))
    guard value.version == snapshotVersion, value.revision == revision else { throw IndexError.invalidIndex }
    return value
}

func build(_ path: URL) throws {
    let request = try JSONDecoder().decode(BuildRequest.self, from: FileHandle.standardInput.readDataToEndOfFile())
    let previous = try? snapshot(path)
    let active = Set(request.references.map(\.imageUrl))
    var photos = (previous?.photos ?? [:]).filter { active.contains($0.key) }
    for (source, file) in request.photos where active.contains(source) {
        autoreleasepool {
            guard let bytes = try? Data(contentsOf: URL(fileURLWithPath: file)),
                  let observations = try? features(bytes),
                  let prints = try? observations.map(archive) else { return }
            photos[source] = prints
        }
    }
    // An unavailable Drive account must not replace the previous index with an empty one.
    if !active.isEmpty && photos.isEmpty { throw IndexError.invalidIndex }
    let index = Snapshot(version: snapshotVersion, revision: revision, refreshedAt: Date(),
                         references: request.references, photos: photos)
    try JSONEncoder().encode(index).write(to: path, options: .atomic)
    print(photos.count)
}

func search(_ path: URL) throws {
    let index = try snapshot(path)
    let upload = FileHandle.standardInput.readDataToEndOfFile()
    guard upload.count <= 512 * 1024 else { throw IndexError.invalidImage }
    let query = try features(upload)
    var distances: [String: Float] = [:]
    for (source, photos) in index.photos {
        autoreleasepool {
            let scores = zip(query, photos).compactMap { (provided, saved) -> Float? in
                guard let candidate = try? unarchive(saved) else { return nil }
                var distance: Float = 0
                guard (try? provided.computeDistance(&distance, to: candidate)) != nil,
                      distance.isFinite else { return nil }
                return distance
            }
            distances[source] = scores.min()
        }
    }
    let ranked = index.references.compactMap { reference -> Match? in
        guard let distance = distances[reference.imageUrl] else { return nil }
        return Match(orderId: reference.orderId, itemId: reference.itemId,
                     imageUrl: reference.imageUrl, distance: distance)
    }.sorted {
        if $0.distance != $1.distance { return $0.distance < $1.distance }
        if $0.orderId != $1.orderId { return $0.orderId < $1.orderId }
        return $0.itemId < $1.itemId
    }
    var orders: Set<String> = []
    var shortlist: [Match] = []
    for match in ranked where orders.insert(match.orderId).inserted {
        shortlist.append(match)
        if shortlist.count == 12 { break }
    }
    FileHandle.standardOutput.write(try JSONEncoder().encode(shortlist))
}

guard CommandLine.arguments.count == 3 else { throw IndexError.arguments }
let command = CommandLine.arguments[1]
let indexPath = URL(fileURLWithPath: CommandLine.arguments[2])
do {
    switch command {
    case "build": try build(indexPath)
    case "search": try search(indexPath)
    case "revision": print("\(snapshotVersion):\(revision)")
    default: throw IndexError.arguments
    }
} catch {
    FileHandle.standardError.write(Data("Order photo index command failed.\n".utf8))
    exit(EXIT_FAILURE)
}
