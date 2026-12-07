import "server-only";

import { randomBytes } from "node:crypto";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";

export function previewProductNameConnection() {
  const deployment = process.env.VERCEL_URL;
  const address = process.env.STOCK_PREVIEW_PRODUCT_NAME_URL;
  const token = process.env.STOCK_PREVIEW_PRODUCT_NAME_TOKEN;
  if (process.env.VERCEL_ENV !== "preview" || !deployment?.endsWith(".vercel.app") ||
      !address || !token || !/^[a-f0-9]{64}$/.test(token)) return undefined;

  let endpoint: URL;
  try {
    endpoint = new URL(address);
  } catch {
    return undefined;
  }
  if (endpoint.protocol !== "https:" || !/^[a-z0-9-]+\.trycloudflare\.com$/.test(endpoint.hostname) ||
      endpoint.pathname !== "/product-drafts/live" || endpoint.port || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash) return undefined;

  return { endpoint, token, origin: `https://${deployment}` };
}

type PreviewConnection = NonNullable<ReturnType<typeof previewProductNameConnection>>;

export function orderPhotoForOpenClaw(source: string, connection: PreviewConnection): string | undefined {
  // The PoC bridge can serve a single synthetic photo for browser verification.
  if (source === new URL("/fixtures/order-item-photo.png", connection.endpoint).href) return source;

  const { preview, driveViewer } = drivePhotoPreview(source, 800);
  return driveViewer ? preview : undefined;
}

export async function requestOpenClawProductName(
  connection: PreviewConnection,
  details: string,
  imageUrl: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  const challenge = randomBytes(16).toString("hex");
  const response = await fetch(connection.endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${connection.token}`,
      "Content-Type": "application/json",
      "X-Stock-Poc-Challenge": challenge,
    },
    body: JSON.stringify({ details, imageUrl }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
  });

  if (!response.ok) throw new Error("Product name service unavailable");
  const result = await response.json();
  const suggestion = typeof result?.suggestion === "string" ? result.suggestion.trim() : "";
  if (result?.source !== "mac-openclaw" || result?.challenge !== challenge ||
      (imageUrl && result?.usedPhoto !== true) ||
      !suggestion || suggestion.length > 200 || /[\r\n\t]/.test(suggestion)) {
    throw new Error("Invalid product name suggestion");
  }
  return suggestion;
}
