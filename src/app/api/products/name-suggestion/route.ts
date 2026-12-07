import { orderPhotoForOpenClaw, previewProductNameConnection, requestOpenClawProductName } from "@/modules/products/infrastructure/openclaw-name-suggestion";

export const runtime = "nodejs";
export const maxDuration = 45;

const headers = { "Cache-Control": "no-store" };
const unavailable = "AI suggestion unavailable. You can still enter a name manually.";
const photoUnavailable = "AI couldn’t read this order item’s photo. You can still enter a name manually.";

export function GET(request: Request) {
  const connection = previewProductNameConnection();
  return Response.json({ enabled: connection?.origin === new URL(request.url).origin }, { headers });
}

export async function POST(request: Request) {
  const connection = previewProductNameConnection();
  if (!connection) return Response.json({ error: unavailable }, { status: 404, headers });
  if (new URL(request.url).origin !== connection.origin || request.headers.get("origin") !== connection.origin) {
    return Response.json({ error: "Open the protected Preview directly." }, { status: 403, headers });
  }

  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return Response.json({ error: "Expected product details." }, { status: 415, headers });
  if (Number(request.headers.get("content-length")) > 4096) {
    return Response.json({ error: "Product details are too long." }, { status: 413, headers });
  }

  const body = await request.text().catch(() => "");
  if (Buffer.byteLength(body, "utf8") > 4096) {
    return Response.json({ error: "Product details are too long." }, { status: 413, headers });
  }
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    return Response.json({ error: "Check the product details and try again." }, { status: 400, headers });
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      !("details" in input) || typeof input.details !== "string" || input.details.length > 200 ||
      !("currentName" in input) || typeof input.currentName !== "string" || input.currentName.length > 200 ||
      !("variant" in input) || typeof input.variant !== "string" || input.variant.length > 100 ||
      ("imageUrl" in input && (typeof input.imageUrl !== "string" || input.imageUrl.length > 2048))) {
    return Response.json({ error: "Check the product details and try again." }, { status: 400, headers });
  }

  const details = input.details.trim();
  const currentName = input.currentName.trim();
  const variant = input.variant.trim();
  const imageSource = "imageUrl" in input && typeof input.imageUrl === "string" ? input.imageUrl.trim() : "";
  const imageUrl = imageSource ? orderPhotoForOpenClaw(imageSource, connection) : undefined;
  if (imageSource && !imageUrl) {
    return Response.json({ code: "product_photo_unavailable", error: photoUnavailable }, { status: 422, headers });
  }
  if (!imageUrl && details.length < 8 && currentName.length < 8) {
    return Response.json({ error: "Enter a few details about the product first." }, { status: 400, headers });
  }

  const context = [
    details && `Details: ${details}`,
    currentName && `Current name: ${currentName.slice(0, 75)}`,
    variant && `Variant: ${variant.slice(0, 90)}`,
  ].filter(Boolean).join("\n");
  try {
    const suggestion = await requestOpenClawProductName(connection, context, imageUrl, request.signal);
    return Response.json({ suggestion }, { headers });
  } catch {
    return Response.json(imageUrl ? { code: "product_photo_unavailable", error: photoUnavailable } : { error: unavailable }, { status: 502, headers });
  }
}
