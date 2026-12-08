import { readFileSync } from "node:fs";

const fixtures = /^\/assets\/movement-ai-uat\/(chair-red|chair-blue|desk|red-label|unlisted|unclear)\.png$/;
const googleImageHosts = new Set(["drive.google.com", "lh3.googleusercontent.com"]);
const types = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
export const maxMovementPhotoBytes = 2 * 1024 * 1024;
const maxOrderSearchUploadBytes = 512 * 1024;
const downloadTimeout = 5_000;

export class MovementAIPhotoError extends Error {
  constructor(code, retryable = false) {
    super(code);
    this.code = code;
    this.retryable = retryable;
  }
}

export function movementAIPhotoSource(raw, width, environment) {
  if (typeof raw !== "string" || raw.length > 2048 || ![240, 400, 800].includes(width)) throw new Error("Invalid photo");
  const fixture = raw.match(fixtures)?.[1];
  if (fixture && environment === "preview") return { fixture };
  const submitted = new URL(raw);
  const id = submitted.searchParams.get("id") ?? "";
  const key = submitted.searchParams.get("resourcekey");
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id) || (key !== null && !/^[A-Za-z0-9_-]{1,200}$/.test(key))) throw new Error("Invalid photo");
  const canonical = new URL("https://drive.google.com/thumbnail");
  canonical.searchParams.set("id", id);
  canonical.searchParams.set("sz", "w" + width);
  if (key) canonical.searchParams.set("resourcekey", key);
  if (canonical.href !== raw) throw new Error("Invalid photo");
  return { url: canonical };
}

export function orderSearchUploadSource(value) {
  const match = typeof value === "string" && /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || match[1].length > Math.ceil(maxOrderSearchUploadBytes / 3) * 4) throw new Error("Invalid upload");
  const bytes = Buffer.from(match[1], "base64");
  if (!matchesType(bytes, "image/jpeg") || bytes.length > maxOrderSearchUploadBytes ||
      bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217 ||
      bytes.toString("base64") !== match[1]) throw new Error("Invalid upload");
  return { upload: bytes };
}

function allowedRedirect(url) {
  return url.protocol === "https:" && googleImageHosts.has(url.hostname) &&
    !url.username && !url.password && !url.port && !url.hash;
}

function matchesType(bytes, type) {
  switch (type) {
    case "image/jpeg": return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png": return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    case "image/webp": return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    case "image/gif": return ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6));
    default: return false;
  }
}

async function download(url, signal, fetcher) {
  // Follow only HTTPS image redirects on the two already-approved Drive hosts.
  for (let n = 0; n <= 3; n++) {
    if (!allowedRedirect(url)) throw new MovementAIPhotoError("photo_unavailable");
    const result = await fetcher(url, { method: "GET", redirect: "manual", signal, headers: { Accept: [...types].join(", ") } });
    if ([301, 302, 303, 307, 308].includes(result.status)) {
      void result.body?.cancel().catch(() => {});
      const location = result.headers.get("location");
      if (!location || n === 3) throw new MovementAIPhotoError("photo_unavailable");
      try { url = new URL(location, url); }
      catch { throw new MovementAIPhotoError("photo_unavailable"); }
      continue;
    }
    if (!result.ok) {
      void result.body?.cancel().catch(() => {});
      const temporary = [408, 425, 429, 500, 502, 503, 504].includes(result.status);
      throw new MovementAIPhotoError(temporary ? "photo_download_failed" : "photo_unavailable", temporary);
    }
    const type = result.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    const length = Number(result.headers.get("content-length"));
    if (!types.has(type) || !result.body || length > maxMovementPhotoBytes) {
      void result.body?.cancel().catch(() => {});
      throw new MovementAIPhotoError(length > maxMovementPhotoBytes ? "photo_too_large" : "photo_invalid");
    }
    const reader = result.body.getReader(), chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > maxMovementPhotoBytes) {
          void reader.cancel().catch(() => {});
          throw new MovementAIPhotoError("photo_too_large");
        }
        chunks.push(part.value);
      }
    } finally { reader.releaseLock(); }
    const image = Buffer.concat(chunks, bytes);
    if (!matchesType(image, type)) throw new MovementAIPhotoError("photo_invalid");
    return dataPart(image, type);
  }
  throw new MovementAIPhotoError("photo_unavailable");
}

export async function movementAIPhotoPart(source, signal, fetcher = fetch) {
  signal.throwIfAborted();
  if (source.upload) return dataPart(source.upload, "image/jpeg");
  if (source.fixture) {
    const bytes = readFileSync(new URL(`../public/assets/movement-ai-uat/${source.fixture}.png`, import.meta.url));
    if (bytes.length > 225_000) throw new MovementAIPhotoError("photo_too_large");
    return dataPart(bytes, "image/png");
  }
  for (let n = 0; n < 2; n++) {
    const attemptSignal = AbortSignal.timeout(downloadTimeout);
    try {
      return await download(source.url, AbortSignal.any([signal, attemptSignal]), fetcher);
    } catch (error) {
      signal.throwIfAborted();
      const failure = error instanceof MovementAIPhotoError ? error :
        attemptSignal.aborted || error?.name === "TimeoutError" ? new MovementAIPhotoError("photo_download_timeout", true) :
          new MovementAIPhotoError("photo_download_failed", true);
      if (!failure.retryable || n === 1) throw failure;
    }
  }
}

function dataPart(bytes, type) {
  return { type: "image_url", image_url: { url: `data:${type};base64,${bytes.toString("base64")}` } };
}
