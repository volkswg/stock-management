import "server-only";
import { aiFeatureEnabled } from "@/config/ai-features";
import { createOpenClawBridgeRequest, openClawBridgeConnection, type OpenClawBridgeConnection as Connection } from "@/infrastructure/external/openclaw/bridge-client";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";
import type { Candidate, Clues, Usage } from "../application/suggest-movement-product";
import { isMovementAIProductId, movementAIFixturePhoto } from "../movement-ai-contracts";

export function movementAIConnection(): Connection | undefined {
  if (aiFeatureEnabled("movement", process.env)) return movementBridgeConnection();
}

function movementBridgeConnection(): Connection | undefined {
  const environment = process.env.VERCEL_ENV;
  const host = process.env.VERCEL_URL;
  const preview = environment === "preview";
  if (environment !== "production" && !preview) return;
  if (preview ? process.env.STOCK_UAT_HOSTED_BROWSER !== "reviewed-preview-movement-ai-uat-v1" ||
      !host || !/^stock-management-[a-z0-9]+-volkswgs-projects\.vercel\.app$/.test(host)
    : !!process.env.STOCK_UAT_HOSTED_BROWSER) return;

  const address = preview
    ? process.env.AI_MOVEMENT_PREVIEW_URL ?? process.env.STOCK_PREVIEW_MOVEMENT_AI_URL
    : process.env.AI_MOVEMENT_URL ?? process.env.STOCK_MOVEMENT_AI_URL;
  const token = preview
    ? process.env.AI_MOVEMENT_PREVIEW_TOKEN ?? process.env.STOCK_PREVIEW_MOVEMENT_AI_TOKEN
    : process.env.AI_MOVEMENT_TOKEN ?? process.env.STOCK_MOVEMENT_AI_TOKEN;
  const origin = preview ? `https://${host}` : process.env.AI_MOVEMENT_ORIGIN ?? process.env.STOCK_MOVEMENT_AI_ORIGIN;

  if (!preview) {
    const otherTokens = [
      process.env.AI_MOVEMENT_PREVIEW_TOKEN, process.env.STOCK_PREVIEW_MOVEMENT_AI_TOKEN,
      process.env.AI_PRODUCT_NAME_TOKEN, process.env.STOCK_PRODUCT_NAME_TOKEN,
    ];
    const previewUrls = [process.env.AI_MOVEMENT_PREVIEW_URL, process.env.STOCK_PREVIEW_MOVEMENT_AI_URL];
    if (otherTokens.includes(token) || previewUrls.includes(address)) return;
  }

  return openClawBridgeConnection({
    address, origin, token, environment, pathname: "/movement-suggestions",
    allowProductionQuickTunnel: (process.env.AI_MOVEMENT_ALLOW_QUICK_TUNNEL ?? process.env.STOCK_MOVEMENT_AI_ALLOW_QUICK_TUNNEL) === "true",
  });
}

export function movementPhotoForAI(source: string, width: 240 | 400 | 800, environment: "preview" | "production") {
  if (environment === "preview" && movementAIFixturePhoto.test(source)) return source;
  const { preview, driveViewer } = drivePhotoPreview(source, width);
  return driveViewer ? preview : "";
}

export function orderImageSearchConnection() {
  if (!aiFeatureEnabled("order_photo_search", process.env)) return;
  const connection = process.env.AI_FEATURE === undefined ? movementAIConnection() : movementBridgeConnection();
  if (connection) return { ...connection, endpoint: new URL("/order-photo-search", connection.endpoint) };
}

export class MovementAICapacityExceeded extends Error {}
export class MovementAIServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly errorSource: "photo_download" | "ai_engine" | "ai_bridge",
    readonly phase: BridgeInput["phase"],
    readonly engineHttpStatus?: number,
  ) { super(message); }
}

type BridgeInput = { phase: "clues" | "catalog"; photo: string } | {
  phase: "product-catalog";
  photo: string;
  exclusionKey: string;
  seenProductIds?: readonly string[];
} | {
  phase: "rank";
  photo: string;
  candidates: { id: string; label: string; photo: string }[];
} | {
  phase: "movement-catalog";
  references: string[];
  candidates: string[];
};
type BridgeError = { error?: unknown; photoKind?: unknown; engineHttpStatus?: unknown };

function bridgeFailure(data: BridgeError, phase: BridgeInput["phase"]) {
  const photo = data.photoKind === "reference" ? "a Product Master reference photo" : "the movement photo";
  const step = phase === "movement-catalog" ? "comparing unlinked movement photos"
    : phase === "rank" || phase === "product-catalog" ? "comparing the product photos" : "reading the movement photo";
  const http = typeof data.engineHttpStatus === "number" && Number.isInteger(data.engineHttpStatus) &&
    data.engineHttpStatus >= 400 && data.engineHttpStatus <= 599 ? data.engineHttpStatus : undefined;
  const fromPhoto = (message: string, status: number, code: string) =>
    new MovementAIServiceError(message, status, code, "photo_download", phase);
  const fromEngine = (message: string, status: number, code: string) =>
    new MovementAIServiceError(message, status, code, "ai_engine", phase, http);
  const fromBridge = (message: string, status: number, code: string) =>
    new MovementAIServiceError(message, status, code, "ai_bridge", phase);

  switch (data.error) {
    case "photo_download_timeout":
      return fromPhoto(`Google Drive timed out while downloading ${photo}, even after a retry. The AI engine was not called for this step.`, 504, data.error);
    case "photo_download_failed":
      return fromPhoto(`Google Drive could not return ${photo} after a retry. The AI engine was not called for this step.`, 502, data.error);
    case "photo_unavailable":
      return fromPhoto(`Google Drive did not make ${photo} available to the AI. Check that the saved photo opens in Drive.`, 422, data.error);
    case "photo_too_large":
      return fromPhoto(`Google Drive returned ${photo} above the AI image size limit. You can still identify the product manually.`, 422, data.error);
    case "photo_invalid":
      return fromPhoto(`Google Drive did not return a supported image for ${photo}. You can still identify the product manually.`, 422, data.error);
    case "engine_timeout":
      return fromEngine(`The AI engine timed out while ${step}.`, 504, data.error);
    case "engine_unreachable":
      return fromEngine("The AI engine on the Mac could not be reached. You can still identify the product manually.", 502, data.error);
    case "engine_rate_limit":
      return fromEngine("The AI engine is rate-limiting requests (HTTP 429). Try again later or search manually.", 429, data.error);
    case "engine_rejected":
      return fromEngine(http === 401 || http === 403
        ? `The AI engine rejected the connection (HTTP ${http}). Ask an operator to check the engine.`
        : `The AI engine rejected the request while ${step}${http ? ` (HTTP ${http})` : ""}.`, 502, data.error);
    case "engine_response_invalid":
      return fromEngine(`The AI engine returned an unreadable result while ${step}. Nothing was linked.`, 502, data.error);
    case "quota_reached":
      return fromBridge("The movement AI call limit was reached. Search manually or try again later.", 429, data.error);
    case "catalog_unavailable":
      return fromBridge(phase === "product-catalog" ? "The Product Master photo index is being prepared. Try again in a moment."
        : "The saved order photos are being prepared. Try again in a moment.", 503, data.error);
    case "product_catalog_stale":
      return fromBridge("The Product Master photo index is refreshing.", 503, data.error);
    case "capacity_reached":
      return fromBridge("The movement AI bridge is processing another suggestion. Try again in a moment or search manually.", 429, data.error);
    default:
      return fromBridge("The movement AI bridge could not complete this request. You can still search manually.", 502, "bridge_unavailable");
  }
}

async function request(connection: Connection, body: BridgeInput, signal: AbortSignal): Promise<{ value: unknown; usage: Usage }> {
  const longSearch = connection.environment === "production" && (body.phase === "product-catalog" || body.phase === "movement-catalog");
  const { challenge, deadline, post } = createOpenClawBridgeRequest(connection, {
    challengeHeader: "X-Stock-Movement-AI-Challenge", signal, timeoutMs: longSearch ? 55_000 : 34_000,
  });
  const bridgeError = (message: string, status: number, code: string) =>
    new MovementAIServiceError(message, status, code, "ai_bridge", body.phase);
  let response: Response, data;
  try {
    response = await post(body);
    data = await response.json().catch(() => undefined);
    deadline.throwIfAborted();
  } catch {
    if (deadline.aborted) throw bridgeError("The movement AI bridge did not answer in time. You can still search manually.", 504, "bridge_timeout");
    throw bridgeError("Inventra could not reach the movement AI bridge. You can still search manually.", 502, "bridge_unreachable");
  }
  const valid = data?.source === "stock-movement-bridge" && data?.challenge === challenge && data?.phase === body.phase;
  if (!response.ok) {
    if (valid) throw bridgeFailure(data, body.phase);
    if (response.status === 429) throw new MovementAICapacityExceeded();
    if (longSearch && response.status === 504) {
      throw bridgeError("The movement AI bridge did not answer in time. You can still search manually.", 504, "bridge_timeout");
    }
    throw bridgeError(`The movement AI bridge returned HTTP ${response.status}. You can still search manually.`, 502, "bridge_http_error");
  }
  if (!valid) throw bridgeError("The movement AI bridge returned an unverified response. Nothing was linked.", 502, "bridge_response_invalid");
  const u = data.usage;
  const isTokenCount = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n < 1_000_000;
  const usage = u && isTokenCount(u.inputTokens) && isTokenCount(u.outputTokens)
    ? { inputTokens: u.inputTokens as number, outputTokens: u.outputTokens as number } : null;
  return { value: data.value, usage };
}

export async function readMovementAIClues(connection: Connection, photo: string, signal: AbortSignal) {
  const reply = await request(connection, { phase: "clues", photo }, signal);
  const raw = reply.value as Partial<Clues> | null;
  if (!raw || typeof raw.code !== "string" || !Array.isArray(raw.terms)) throw bridgeFailure({ error: "engine_response_invalid" }, "clues");
  const normalize = (term: string) => term.trim().toLowerCase();
  return { usage: reply.usage, value: {
    code: raw.code.trim().slice(0, 80),
    terms: [...new Set(raw.terms.filter((x): x is string => typeof x === "string").map(normalize)
      .filter(x => x.length >= 2 && x.length <= 45))].slice(0, 8),
  } };
}

export async function rankMovementAICandidates(connection: Connection, photo: string, candidates: Candidate[], signal: AbortSignal) {
  const reply = await request(connection, {
    phase: "rank", photo, candidates: candidates.map(c => ({ id: c.id, label: [c.productCode, c.productName, c.variant].filter(Boolean).join(" · ").slice(0, 180), photo: c.photo })),
  }, signal);
  if (!Array.isArray(reply.value) || reply.value.some(id => typeof id !== "string")) throw bridgeFailure({ error: "engine_response_invalid" }, "rank");
  return { usage: reply.usage, value: reply.value as string[] };
}

export type OrderPhotoReference = { orderId: string; itemId: string; imageUrl: string };

export type ProductPhotoReference = { productId: string; imageUrl: string };

export async function searchUnlinkedMovementPhotos(connection: Connection, references: string[], candidates: string[], signal: AbortSignal) {
  const { value } = await request(connection, { phase: "movement-catalog", references, candidates }, signal);
  const result = value as { matches?: unknown; unavailablePhotos?: unknown; referenceCount?: unknown } | null;
  const validMatch = (match: unknown): match is { id: string; score: number } => {
    if (!match || typeof match !== "object" || !("id" in match) || !("score" in match)) return false;
    return typeof match.id === "string" && /^[1-9][0-9]?$/.test(match.id) && Number(match.id) <= candidates.length &&
      typeof match.score === "number" && Number.isInteger(match.score) && match.score >= 40 && match.score <= 100;
  };
  if (!Array.isArray(result?.matches) || result.matches.length > 12 || !result.matches.every(validMatch) ||
      new Set(result.matches.map(({ id }) => id)).size !== result.matches.length ||
      typeof result.unavailablePhotos !== "number" || !Number.isInteger(result.unavailablePhotos) ||
      result.unavailablePhotos < 0 || result.unavailablePhotos > candidates.length ||
      typeof result.referenceCount !== "number" || !Number.isInteger(result.referenceCount) ||
      result.referenceCount < 0 || result.referenceCount > references.length ||
      (result.referenceCount === 0 && (result.matches.length || result.unavailablePhotos !== candidates.length))) {
    throw bridgeFailure({ error: "engine_response_invalid" }, "movement-catalog");
  }
  return {
    matches: result.matches.map(({ id, score }) => ({ position: Number(id) - 1, score })).sort((a, b) => b.score - a.score),
    unavailablePhotos: result.unavailablePhotos,
    referenceCount: result.referenceCount,
  };
}

export async function searchMovementProductPhotos(connection: Connection, photo: string, exclusionKey: string, signal: AbortSignal,
  seenProductIds: readonly string[] = []) {
  const { value, usage } = await request(connection, {
    phase: "product-catalog", photo, exclusionKey, ...(seenProductIds.length ? { seenProductIds } : {}),
  }, signal);
  const result = value as { references?: unknown; unavailablePhotos?: unknown; calls?: unknown } | null;
  if (!Array.isArray(result?.references) || result.references.length > 12 || !result.references.every(row => isMovementAIProductId(row?.productId) &&
      typeof row.imageUrl === "string" && row.imageUrl.length > 0 && row.imageUrl.length <= 2048) ||
      new Set(result.references.map(row => row.productId)).size !== result.references.length ||
      typeof result.unavailablePhotos !== "number" || !Number.isSafeInteger(result.unavailablePhotos) || result.unavailablePhotos < 0 ||
      typeof result.calls !== "number" || !Number.isSafeInteger(result.calls) || result.calls < 0 || result.calls > 30 ||
      (result.calls === 0 && result.references.length > 0)) throw bridgeFailure({}, "product-catalog");
  return {
    references: result.references.map(({ productId, imageUrl }): ProductPhotoReference => ({ productId, imageUrl })),
    unavailablePhotos: result.unavailablePhotos,
    usage: { calls: result.calls, inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null },
  };
}

export async function searchOrderPhotoCatalog(connection: Connection, photo: string, signal: AbortSignal) {
  const { value } = await request(connection, { phase: "catalog", photo }, signal);
  const result = value as { references?: unknown; unavailablePhotos?: unknown } | null;
  const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
  if (!Array.isArray(result?.references) || result.references.length > 12 || !result.references.every(row => validId(row?.orderId) &&
      validId(row?.itemId) && typeof row.imageUrl === "string" && row.imageUrl.length > 0 &&
      row.imageUrl.length <= 2048) || typeof result.unavailablePhotos !== "number" ||
      !Number.isSafeInteger(result.unavailablePhotos) || result.unavailablePhotos < 0) throw bridgeFailure({}, "catalog");
  return {
    references: result.references.map(({ orderId, itemId, imageUrl }): OrderPhotoReference => ({ orderId, itemId, imageUrl })),
    unavailablePhotos: result.unavailablePhotos,
  };
}
