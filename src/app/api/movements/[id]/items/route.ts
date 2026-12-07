import { withPersistence } from "@/composition/postgres/route";
import { createBusinessDatabase } from "@/composition/postgres/service";
import { withStagingUploadCleanup } from "@/composition/staging-upload-cleanup";
import { getConfig } from "@/config";
import { createGoogleDriveServiceFromConfig } from "@/infrastructure/files/google-drive";
import { addWebMovementItem, readWebMovementItemOptions, WebMovementItemRejection } from "@/modules/inventory/web-movement-item-server";
import { isMovementPhotoType, movementPhotoExtensions, movementPhotoMaxBytes, webMovementItemId, type MovementPhotoType } from "@/modules/inventory/web-movement-item-contracts";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const rejected = (error: string, status: number) => Response.json({ error, code: "movement_item_not_uploaded" }, { status });

async function getOptions(_request: Request, { params }: Context) {
  try {
    return Response.json(await readWebMovementItemOptions((await params).id.trim()));
  } catch (error) {
    if (error instanceof WebMovementItemRejection) return rejected(error.message, error.status);
    throw error;
  }
}

async function addItem(request: Request, { params }: Context) {
  const movementId = (await params).id.trim();
  const itemId = webMovementItemId(request.headers.get("Idempotency-Key") || "");
  if (!itemId) return rejected("A valid movement item request key is required.", 428);
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data;")) return rejected("Select a photo to upload.", 415);
  const form = await request.formData();
  const photo = form.get("photo"), shopId = form.get("shopId");
  if ([...form.keys()].length !== 2 || typeof shopId !== "string" || !shopId.trim() || shopId.length > 160 ||
      !(photo instanceof File) || !photo.size || !isMovementPhotoType(photo.type)) {
    return rejected("Select a destination shop and one JPEG, PNG or WebP photo.", 400);
  }
  if (photo.size > movementPhotoMaxBytes) return rejected("The photo must be 4 MB or smaller.", 413);
  const type = photo.type;
  const bytes = Buffer.from(await photo.arrayBuffer());
  if (!hasPhotoSignature(bytes, type)) return rejected("This file does not match its image format.", 415);

  const drive = createGoogleDriveServiceFromConfig(getConfig());
  if (!drive) return rejected("Photo upload is unavailable. Ask an operator to check the Drive connection.", 503);
  try {
    const result = await withStagingUploadCleanup(drive, tracked => addWebMovementItem({
      storage: createBusinessDatabase(), movementId, itemId, shopId,
      upload: async () => (await tracked.uploadImage({
        bytes, contentType: type, fileName: `movement-${itemId}.${movementPhotoExtensions[type]}`,
      })).webViewLink,
    }));
    return Response.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof WebMovementItemRejection) return rejected(error.message, error.status);
    throw error;
  }
}

function hasPhotoSignature(bytes: Buffer, type: MovementPhotoType) {
  if (type === "image/jpeg") return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === "image/png") return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

export const GET = withPersistence(getOptions);
export const POST = withPersistence(addItem);
