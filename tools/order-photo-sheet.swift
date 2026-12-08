import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct Tile: Decodable {
    let id: String
    let file: String
}

enum SheetError: Error { case invalidInput, imageCreationFailed }

let columns = 7
let rows = 6
let cell = 192
let label = 30

func thumbnail(_ path: String) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let details = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = details[kCGImagePropertyPixelWidth] as? Int,
          let height = details[kCGImagePropertyPixelHeight] as? Int,
          (1...8_000).contains(width), (1...8_000).contains(height),
          width * height <= 32_000_000 else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: cell - 8,
    ] as CFDictionary)
}

func makeSheet(destination: URL) throws -> [String] {
    let tiles = try JSONDecoder().decode([Tile].self, from: FileHandle.standardInput.readDataToEndOfFile())
    guard !tiles.isEmpty, tiles.count <= columns * rows,
          let space = CGColorSpace(name: CGColorSpace.sRGB),
          let graphics = CGContext(data: nil, width: min(columns, tiles.count) * cell,
                                   height: ((tiles.count + columns - 1) / columns) * (cell + label),
                                   bitsPerComponent: 8, bytesPerRow: 0,
                                   space: space,
                                   bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw SheetError.invalidInput }

    graphics.setFillColor(gray: 1, alpha: 1)
    graphics.fill(CGRect(x: 0, y: 0, width: graphics.width, height: graphics.height))
    let font = CTFontCreateWithName("Menlo-Bold" as CFString, 21, nil)
    let attributes: [NSAttributedString.Key: Any] = [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1),
    ]
    var rendered: [String] = []
    for (position, tile) in tiles.enumerated() {
        guard let image = thumbnail(tile.file) else { continue }
        let x = CGFloat(position % columns * cell)
        let y = CGFloat(graphics.height - (position / columns + 1) * (cell + label))
        graphics.setStrokeColor(gray: 0.75, alpha: 1)
        graphics.stroke(CGRect(x: x + 1, y: y + 1, width: CGFloat(cell - 2), height: CGFloat(cell + label - 2)))
        graphics.draw(image, in: CGRect(x: x + CGFloat(cell - image.width) / 2,
                                       y: y + CGFloat(label) + CGFloat(cell - image.height) / 2,
                                       width: CGFloat(image.width), height: CGFloat(image.height)))
        graphics.textPosition = CGPoint(x: x + 12, y: y + 7)
        CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: tile.id, attributes: attributes)), graphics)
        rendered.append(tile.id)
    }
    if rendered.isEmpty { return rendered }
    guard let image = graphics.makeImage(),
          let output = CGImageDestinationCreateWithURL(destination as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw SheetError.imageCreationFailed }
    CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
    guard CGImageDestinationFinalize(output) else { throw SheetError.imageCreationFailed }
    return rendered
}

do {
    guard CommandLine.arguments.count == 2 else { throw SheetError.invalidInput }
    let rendered = try makeSheet(destination: URL(fileURLWithPath: CommandLine.arguments[1]))
    FileHandle.standardOutput.write(try JSONEncoder().encode(rendered))
} catch {
    FileHandle.standardError.write(Data("Could not compose the order photo sheet.\n".utf8))
    exit(EXIT_FAILURE)
}
