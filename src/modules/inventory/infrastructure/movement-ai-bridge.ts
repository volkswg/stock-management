import "server-only";
import { randomBytes } from "node:crypto";
import { drivePhotoPreview } from "@/shared/lib/drive-photo-preview";
import type { Candidate, Clues, Usage } from "../application/suggest-movement-product";
import { movementAIFixturePhoto } from "../movement-ai-contracts";

type Connection = { origin: string; endpoint: URL; token: string; environment: "preview" | "production" };

export function movementAIConnection(): Connection | undefined {
  const environment = process.env.VERCEL_ENV;
  const host = process.env.VERCEL_URL;
  const preview = environment === "preview";
  if (environment !== "production" && !preview) return;
  if (preview ? process.env.STOCK_UAT_HOSTED_BROWSER !== "reviewed-preview-movement-ai-uat-v1" ||
      !host || !/^stock-management-[a-z0-9]+-volkswgs-projects\.vercel\.app$/.test(host)
    : process.env.STOCK_MOVEMENT_AI_ENABLED !== "true" || !!process.env.STOCK_UAT_HOSTED_BROWSER) return;

  const address = preview ? process.env.STOCK_PREVIEW_MOVEMENT_AI_URL : process.env.STOCK_MOVEMENT_AI_URL;
  const token = preview ? process.env.STOCK_PREVIEW_MOVEMENT_AI_TOKEN : process.env.STOCK_MOVEMENT_AI_TOKEN;
  const origin = preview ? `https://${host}` : process.env.STOCK_MOVEMENT_AI_ORIGIN;
  if (!address || !origin || !token || !/^[a-f0-9]{64}$/.test(token)) return;
  if (!preview && (token === process.env.STOCK_PREVIEW_MOVEMENT_AI_TOKEN || token === process.env.STOCK_PRODUCT_NAME_TOKEN ||
      address === process.env.STOCK_PREVIEW_MOVEMENT_AI_URL)) return;

  try {
    const endpoint = new URL(address), app = new URL(origin);
    if (app.protocol !== "https:" || app.origin !== origin || app.port ||
        endpoint.protocol !== "https:" || endpoint.origin === origin || endpoint.port || endpoint.username ||
        endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/movement-suggestions") return;
    const quick = /^[a-z0-9-]+\.trycloudflare\.com$/.test(endpoint.hostname);
    if (preview && !quick) return;
    if (!preview && (quick ? process.env.STOCK_MOVEMENT_AI_ALLOW_QUICK_TUNNEL !== "true"
      : !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(endpoint.hostname) ||
        /(?:^|\.)(?:trycloudflare\.com|localhost|local|internal|test|example|invalid)$/.test(endpoint.hostname))) return;
    return { origin, endpoint, token, environment };
  } catch { return; }
}

export function movementPhotoForAI(source: string, width: 400 | 800, environment: "preview" | "production") {
  if (environment === "preview" && movementAIFixturePhoto.test(source)) return source;
  const { preview, driveViewer } = drivePhotoPreview(source, width);
  return driveViewer ? preview : "";
}

export class MovementAICapacityExceeded extends Error {}
type BridgeInput = { phase: "clues"; photo: string } | {
  phase: "rank";
  photo: string;
  candidates: { id: string; label: string; photo: string }[];
};

async function request(connection: Connection, body: BridgeInput, signal: AbortSignal): Promise<{ value: unknown; usage: Usage }> {
  const challenge = randomBytes(16).toString("hex");
  const response = await fetch(connection.endpoint, {
    method: "POST", headers: {
      Authorization: `Bearer ${connection.token}`, "Content-Type": "application/json", "X-Stock-Movement-AI-Challenge": challenge,
    },
    body: JSON.stringify(body), cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (response.status === 429) throw new MovementAICapacityExceeded();
  if (!response.ok) throw new Error("Movement AI unavailable");
  const data = await response.json();
  if (data?.source !== "stock-movement-bridge" || data?.challenge !== challenge || data?.phase !== body.phase) {
    throw new Error("Invalid movement AI acknowledgement");
  }
  const u = data.usage;
  const isTokenCount = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n < 1_000_000;
  const usage = u && isTokenCount(u.inputTokens) && isTokenCount(u.outputTokens)
    ? { inputTokens: u.inputTokens as number, outputTokens: u.outputTokens as number } : null;
  return { value: data.value, usage };
}

export async function readMovementAIClues(connection: Connection, photo: string, signal: AbortSignal) {
  const reply = await request(connection, { phase: "clues", photo }, signal);
  const raw = reply.value as Partial<Clues> | null;
  if (!raw || typeof raw.code !== "string" || !Array.isArray(raw.terms)) throw new Error("Invalid photo clues");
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
  if (!Array.isArray(reply.value) || reply.value.some(id => typeof id !== "string")) throw new Error("Invalid candidate ranking");
  return { usage: reply.usage, value: reply.value as string[] };
}
