import { withStagingUploadCleanup } from "@/composition/staging-upload-cleanup";
import { withPersistence } from "@/composition/postgres/route";
import { NextResponse } from "next/server";
import { getConfig } from "@/config";
import { createGoogleDriveServiceFromConfig } from "@/infrastructure/files/google-drive";
import { createBusinessDatabase } from "@/composition/postgres/service";
import {
  addOrderItemsFromUploadedImages,
  createOrderBill,
  createOrderItem,
  orderExists,
} from "@/modules/orders/server";
import type { UploadedOrderCreationImage } from "@/modules/orders/contracts";

export const runtime = "nodejs";

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;

type OrderImageType = "bill" | "product";

async function POSTOperation(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const orderId = id.trim();
    if (!orderId) {
      return NextResponse.json(
        { error: "Order ID is required." },
        { status: 400 },
      );
    }

    if (request.headers.get("content-type")?.split(";")[0] === "application/json") {
      return await addUploadedItems(request, orderId);
    }
    const upload = await readImageUpload(request);
    if (!upload) {
      return NextResponse.json(
        { error: "Select a JPEG, PNG, or WebP image up to 10 MB." },
        { status: 400 },
      );
    }

    const config = getConfig();
    const storage = createBusinessDatabase();
    const hasOrder = await orderExists({ storage, orderId });
    if (!hasOrder) {
      return NextResponse.json({ error: "Order not found." }, { status: 404 });
    }

    const googleDriveService = createGoogleDriveServiceFromConfig(config);
    if (!googleDriveService) {
      return NextResponse.json(
        { error: "Google Drive is not configured." },
        { status: 503 },
      );
    }

    return await withStagingUploadCleanup(googleDriveService, async (googleDriveService) => {
      const driveFile = await googleDriveService.uploadImage({
        fileName: createImageFileName(orderId, upload.image, upload.imageType),
        contentType: upload.image.type,
        bytes: Buffer.from(await upload.image.arrayBuffer()),
      });
      const record =
        upload.imageType === "bill"
          ? await createOrderBill({
              storage,
              orderId,
              imageUrl: driveFile.webViewLink,
              createdBy: "web",
            })
          : await createOrderItem({
              storage,
              orderId,
              imageUrl: driveFile.webViewLink,
              createdBy: "web",
            });

      return NextResponse.json(
        { imageType: upload.imageType, record },
        { status: 201 },
      );
    });
  } catch (error) {
    console.error("Failed to upload order image", {
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "Failed to upload order image." },
      { status: 500 },
    );
  }
}

function attachmentRejected(error: string, status = 400) {
  return NextResponse.json({ error, code: "order_attachment_rejected" }, { status });
}

async function addUploadedItems(request: Request, orderId: string): Promise<NextResponse> {
  const value: unknown = await request.json().catch(() => undefined);
  if (!value || typeof value !== "object" || !("images" in value) ||
      !Array.isArray(value.images) || !value.images.length) {
    return attachmentRejected("Select at least one uploaded product photo.");
  }

  const images: UploadedOrderCreationImage[] = [];
  const keys = new Set<string>();
  for (const image of value.images as unknown[]) {
    if (!image || typeof image !== "object" || !("id" in image) || !("url" in image) ||
        !("imageType" in image) || !("uploadKey" in image)) {
      return attachmentRejected("Select only completed product photo uploads.");
    }
    const { id, url, imageType, uploadKey } = image;
    if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
        typeof url !== "string" || url.length === 0 || url.length > 4096 || imageType !== "product" ||
        typeof uploadKey !== "string" || !/^order-image:[a-f0-9-]{36}$/.test(uploadKey) || keys.has(uploadKey)) {
      return attachmentRejected("Select distinct, completed product photo uploads.");
    }
    keys.add(uploadKey);
    images.push({ id, url, imageType, uploadKey });
  }

  const result = await addOrderItemsFromUploadedImages({ storage: createBusinessDatabase(), orderId, images });
  if (result.outcome === "not_found") return attachmentRejected("Order not found.", 404);
  if (result.outcome === "invalid_upload") return attachmentRejected("A photo upload is missing or no longer available. Review the selected photos.");
  return NextResponse.json({ items: result.items }, { status: 201 });
}

async function readImageUpload(
  request: Request,
): Promise<{ image: File; imageType: OrderImageType } | undefined> {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return undefined;
  }

  const image = formData.get("image");
  const imageType = formData.get("imageType");
  if (
    !(image instanceof File) ||
    image.size === 0 ||
    image.size > MAX_IMAGE_SIZE_BYTES ||
    !ALLOWED_IMAGE_TYPES.has(image.type) ||
    !isOrderImageType(imageType)
  ) {
    return undefined;
  }

  return { image, imageType };
}

function isOrderImageType(value: FormDataEntryValue | null): value is OrderImageType {
  return value === "bill" || value === "product";
}

function createImageFileName(
  orderId: string,
  image: File,
  imageType: OrderImageType,
): string {
  const extension = getImageExtension(image.type);
  return [
    `order-${imageType}`,
    sanitizeFileNamePart(orderId),
    Date.now(),
  ].join("-") + extension;
}

function sanitizeFileNamePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function getImageExtension(contentType: string): string {
  if (contentType === "image/jpeg") return ".jpg";
  if (contentType === "image/png") return ".png";
  if (contentType === "image/webp") return ".webp";
  return "";
}

export const POST = withPersistence(POSTOperation);
