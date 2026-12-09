import "server-only";

import { randomBytes } from "node:crypto";
import { aiFeatureEnabled } from "@/config/ai-features";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";

type Connection = { endpoint: URL; origin: string; token: string; environment: "preview" | "production" };

export function productNameConnection(): Connection | undefined {
  const environment = process.env.VERCEL_ENV;
  if (environment !== "preview" && environment !== "production") return;
  const preview = environment === "preview";
  const deployment = process.env.VERCEL_URL;
  if (!aiFeatureEnabled("product_name", process.env) || (preview && !deployment?.endsWith(".vercel.app"))) return;
  const address = preview
    ? process.env.AI_PRODUCT_NAME_PREVIEW_URL ?? process.env.STOCK_PREVIEW_PRODUCT_NAME_URL
    : process.env.AI_PRODUCT_NAME_URL ?? process.env.STOCK_PRODUCT_NAME_URL;
  const token = preview
    ? process.env.AI_PRODUCT_NAME_PREVIEW_TOKEN ?? process.env.STOCK_PREVIEW_PRODUCT_NAME_TOKEN
    : process.env.AI_PRODUCT_NAME_TOKEN ?? process.env.STOCK_PRODUCT_NAME_TOKEN;
  const origin = preview ? `https://${deployment}` : process.env.AI_PRODUCT_NAME_ORIGIN ?? process.env.STOCK_PRODUCT_NAME_ORIGIN;
  if (!address || !origin || !token || !/^[a-f0-9]{64}$/.test(token)) return;

  let endpoint: URL;
  try {
    endpoint = new URL(address);
    const publicUrl = new URL(origin);
    if (publicUrl.protocol !== "https:" || publicUrl.origin !== origin || publicUrl.port) return;
  } catch {
    return;
  }
  if (endpoint.protocol !== "https:" || endpoint.origin === origin || endpoint.pathname !== "/product-drafts/live" ||
      endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;
  const quickTunnel = /^[a-z0-9-]+\.trycloudflare\.com$/.test(endpoint.hostname);
  if (preview && !quickTunnel) return;
  if (!preview) {
    if (quickTunnel && (process.env.AI_PRODUCT_NAME_ALLOW_QUICK_TUNNEL ?? process.env.STOCK_PRODUCT_NAME_ALLOW_QUICK_TUNNEL) !== "true") return;
    if (!quickTunnel && (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(endpoint.hostname) ||
      /(?:^|\.)(?:trycloudflare\.com|localhost|local|internal|test|example|invalid)$/.test(endpoint.hostname))) return;
    const previewTokens = [process.env.AI_PRODUCT_NAME_PREVIEW_TOKEN, process.env.STOCK_PREVIEW_PRODUCT_NAME_TOKEN];
    if (previewTokens.includes(token)) return;
  }

  return { endpoint, token, origin, environment };
}

export function orderPhotoForOpenClaw(source: string, connection: Connection): string | undefined {
  // The PoC bridge can serve a single synthetic photo for browser verification.
  if (connection.environment === "preview" &&
    source === new URL("/fixtures/order-item-photo.png", connection.endpoint).href) return source;

  const { preview, driveViewer } = drivePhotoPreview(source, 800);
  return driveViewer ? preview : undefined;
}

export class ProductNameCapacityExceeded extends Error {}

export async function requestOpenClawProductName(
  connection: Connection,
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
      [connection.environment === "preview" ? "X-Stock-Poc-Challenge" : "X-Stock-Name-Challenge"]: challenge,
    },
    body: JSON.stringify({ details, imageUrl }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
  });

  if (response.status === 429) throw new ProductNameCapacityExceeded();
  if (!response.ok) throw new Error("Product name service unavailable");
  const result = await response.json();
  const suggestion = typeof result?.suggestion === "string" ? result.suggestion.trim() : "";
  const expectedSource = connection.environment === "preview" ? "mac-openclaw" : "stock-name-bridge";
  if (result?.source !== expectedSource || result?.challenge !== challenge ||
      (imageUrl && result?.usedPhoto !== true) ||
      !suggestion || suggestion.length > 200 || /[\u0000-\u001f\u007f]/.test(suggestion) ||
      (connection.environment === "production" && !/[ก-ฮ]/u.test(suggestion))) {
    throw new Error("Invalid product name suggestion");
  }
  return suggestion;
}
