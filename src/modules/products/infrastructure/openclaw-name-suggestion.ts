import "server-only";

import { randomBytes } from "node:crypto";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";

type Connection = {
  endpoint: URL;
  origin: string;
  token: string;
  environment: "preview" | "production";
  guarded: boolean;
  stagingPhoto?: string;
};

export function productNameConnection(): Connection | undefined {
  const environment = process.env.VERCEL_ENV;
  if (environment !== "preview" && environment !== "production") return;
  const preview = environment === "preview";
  const deployment = process.env.VERCEL_URL;
  if (preview ? !deployment?.endsWith(".vercel.app") : process.env.STOCK_PRODUCT_NAME_ENABLED !== "true") return;
  const address = preview ? process.env.STOCK_PREVIEW_PRODUCT_NAME_URL : process.env.STOCK_PRODUCT_NAME_URL;
  const token = preview ? process.env.STOCK_PREVIEW_PRODUCT_NAME_TOKEN : process.env.STOCK_PRODUCT_NAME_TOKEN;
  const origin = preview ? `https://${deployment}` : process.env.STOCK_PRODUCT_NAME_ORIGIN;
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
    if (quickTunnel && process.env.STOCK_PRODUCT_NAME_ALLOW_QUICK_TUNNEL !== "true") return;
    if (!quickTunnel && (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(endpoint.hostname) ||
      /(?:^|\.)(?:trycloudflare\.com|localhost|local|internal|test|example|invalid)$/.test(endpoint.hostname))) return;
    if (token === process.env.STOCK_PREVIEW_PRODUCT_NAME_TOKEN) return;
  }

  const fixture = preview ? process.env.STOCK_PREVIEW_PRODUCT_NAME_TEST_PHOTO : undefined;
  const staged = fixture ? drivePhotoPreview(fixture, 800) : undefined;
  if (fixture && !staged?.driveViewer) return;

  return { endpoint, token, origin, environment, guarded: !preview || Boolean(staged), stagingPhoto: staged?.preview };
}

export function orderPhotoForOpenClaw(source: string, connection: Connection): string | undefined {
  // The PoC bridge can serve a single synthetic photo for browser verification.
  if (!connection.guarded &&
    source === new URL("/fixtures/order-item-photo.png", connection.endpoint).href) return source;

  const { preview, driveViewer } = drivePhotoPreview(source, 800);
  if (connection.stagingPhoto && preview !== connection.stagingPhoto) return;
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
      [connection.guarded ? "X-Stock-Name-Challenge" : "X-Stock-Poc-Challenge"]: challenge,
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
  const expectedSource = connection.guarded ? "stock-name-bridge" : "mac-openclaw";
  if (result?.source !== expectedSource || result?.challenge !== challenge ||
      (imageUrl && result?.usedPhoto !== true) ||
      !suggestion || suggestion.length > 200 || /[\u0000-\u001f\u007f]/.test(suggestion) ||
      (connection.guarded && !/[ก-ฮ]/u.test(suggestion))) {
    throw new Error("Invalid product name suggestion");
  }
  return suggestion;
}
