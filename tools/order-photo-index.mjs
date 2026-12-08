import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drivePhotoPreview } from "../src/shared/lib/drive-photo-preview.ts";
import { movementAIPhotoPart, movementAIPhotoSource } from "./movement-ai-photos.mjs";

const origin = "https://inventra-beta-one.vercel.app";
const ageLimit = 20 * 60_000;
const refreshBackoff = 60_000;
const buildLimit = 5 * 60_000;
const searchLimit = 7_000;
const pageSize = 100;
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function execute(file, args, input, timeout, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, signal, maxBuffer: 256 * 1024 }, (error, stdout) => {
      if (error) reject(new Error("The Mac photo index command failed."));
      else resolve(stdout);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function readReferences(fetcher) {
  const references = [];
  const seenOrders = new Set();
  let total;
  for (let page = 1; total === undefined || seenOrders.size < total; page++) {
    const response = await fetcher(`${origin}/api/orders?page=${page}&pageSize=${pageSize}`, {
      redirect: "error", signal: AbortSignal.timeout(12_000), cache: "no-store",
    });
    if (!response.ok) throw new Error("The Orders list did not load.");
    const result = await response.json();
    if (result.page !== page || result.pageSize !== pageSize || !Number.isSafeInteger(result.total)
        || result.total < 0 || (total !== undefined && result.total !== total) ||
        !Array.isArray(result.orders) || result.orders.length !== Math.min(pageSize, result.total - seenOrders.size)) {
      throw new Error("The Orders list changed during the index refresh.");
    }
    total = result.total;
    for (const order of result.orders) {
      if (typeof order?.id !== "string" || !id.test(order.id) || seenOrders.has(order.id) || !Array.isArray(order.productImages)) {
        throw new Error("The Orders list returned an invalid photo reference.");
      }
      seenOrders.add(order.id);
      if (/^UAT-/i.test(order.id)) continue;
      for (const item of order.productImages) {
        if (typeof item?.id !== "string" || !id.test(item.id) || item.orderId !== order.id || typeof item.imageUrl !== "string" || item.imageUrl.length > 2048) continue;
        if (!drivePhotoPreview(item.imageUrl, 400).driveViewer) continue;
        references.push({ orderId: order.id, itemId: item.id, imageUrl: item.imageUrl });
      }
    }
  }
  return references;
}

export async function refreshOrderPhotoIndex(tool, path, fetcher = fetch) {
  if (!isAbsolute(tool) || !isAbsolute(path)) throw new Error("The order photo index requires absolute paths.");
  const references = await readReferences(fetcher);
  let previous = {};
  const format = (await execute(tool, ["revision", path], "", searchLimit)).trim();
  try {
    const snapshot = JSON.parse(await readFile(path, "utf8"));
    if ([snapshot.version, snapshot.revision].join(":") === format) previous = snapshot.photos ?? {};
  } catch {
    // An absent or unreadable snapshot is rebuilt from the active references.
  }
  const missing = [...new Set(references.map(row => row.imageUrl))].filter(url => !Object.hasOwn(previous, url));
  const work = await mkdtemp(join(dirname(path), ".order-photo-refresh-"));
  const photos = Object.create(null);
  try {
    for (let offset = 0; offset < missing.length; offset += 8) {
      await Promise.all(missing.slice(offset, offset + 8).map(async (url, index) => {
        const { preview } = drivePhotoPreview(url, 240);
        try {
          const source = movementAIPhotoSource(preview, 240, "production");
          const part = await movementAIPhotoPart(source, AbortSignal.timeout(10_000), fetcher);
          const bytes = Buffer.from(part.image_url.url.split(",")[1], "base64");
          const file = join(work, String(offset + index));
          await writeFile(file, bytes, { mode: 0o600 });
          photos[url] = file;
        } catch {
          // An unreadable image stays eligible for the next refresh.
        }
      }));
    }
    return await execute(tool, ["build", path], JSON.stringify({ references, photos }), buildLimit);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function createOrderPhotoLookup(tool, path) {
  if (!tool || !path || !isAbsolute(tool) || !isAbsolute(path) || !existsSync(tool)) return;
  let refreshing = false;
  let lastAttempt = 0;
  return async (image, signal) => {
    const current = await stat(path).catch(() => undefined);
    if ((!current || Date.now() - current.mtimeMs > ageLimit) && !refreshing &&
        Date.now() - lastAttempt > refreshBackoff) {
      refreshing = true;
      lastAttempt = Date.now();
      const script = fileURLToPath(import.meta.url);
      void execute(process.execPath, [script, tool, path], "", buildLimit).catch(() => {
        console.warn("The Mac order photo index could not refresh.");
      }).finally(() => { refreshing = false; });
    }
    if (!current) return [];
    const response = JSON.parse(await execute(tool, ["search", path], image, searchLimit, signal));
    if (!Array.isArray(response) || response.length > 12 || response.some(row => typeof row?.orderId !== "string" || !id.test(row.orderId) ||
        typeof row.itemId !== "string" || !id.test(row.itemId) || typeof row.imageUrl !== "string" || row.imageUrl.length > 2048 ||
        !Number.isFinite(row.distance) || row.distance < 0)) throw new Error("Invalid order photo index result.");
    return response;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  try {
    const count = await refreshOrderPhotoIndex(process.argv[2] ?? "", process.argv[3] ?? "");
    console.log(`Indexed ${count.trim()} distinct order photos.`);
  } catch {
    process.exitCode = 1;
    console.error("Could not refresh the order photo index.");
  }
}
