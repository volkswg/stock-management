import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drivePhotoPreview } from "../src/shared/lib/drive-photo-preview.ts";
import { movementAIPhotoPart, movementAIPhotoSource } from "./movement-ai-photos.mjs";

const origin = "https://inventra-beta-one.vercel.app";
const maxAge = 20 * 60_000;
const retryDelay = 60_000;
const refreshLimit = 5 * 60_000;
const pageSize = 100;
const tilesPerSheet = 42;
export const orderCatalogSheetsPerCall = 7;
const id = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const jpeg = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

function execute(file, args, input, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { timeout, maxBuffer: 16 * 1024 }, (error, stdout) => {
      if (error) reject(new Error("The order photo catalog tool failed."));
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

const productId = /^[1-9][0-9]{0,18}$/;

async function readProductReferences(fetcher) {
  const references = [];
  const excludedIds = [];
  const seen = new Set();
  let after = null;
  do {
    const url = new URL("/api/products", origin);
    url.searchParams.set("paged", "1");
    if (after) url.searchParams.set("after", after);
    const response = await fetcher(url.href, { redirect: "error", signal: AbortSignal.timeout(12_000), cache: "no-store" });
    if (!response.ok) throw Error("Product Master did not load.");
    const { products, nextCursor } = await response.json();
    if (!Array.isArray(products) || products.length > 30 ||
        (nextCursor !== null && (typeof nextCursor !== "string" || nextCursor !== products.at(-1)?.id))) {
      throw Error("Invalid Product Master photo page.");
    }
    for (const row of products) {
      if (typeof row?.id !== "string" || !productId.test(row.id) || seen.has(row.id) || typeof row.productCode !== "string") {
        throw Error("Invalid Product Master photo reference.");
      }
      seen.add(row.id);
      if (row.excludeFromMovementAI !== undefined && typeof row.excludeFromMovementAI !== "boolean") {
        throw Error("Invalid Product Master movement AI exclusion.");
      }
      if (row.deletedAt || /^UAT-/i.test(row.productCode)) continue;
      if (row.excludeFromMovementAI) excludedIds.push(row.id);
      else if (imageReference(row)) {
        references.push({ productId: row.id, imageUrl: row.imageUrl });
      }
    }
    after = nextCursor;
  } while (after !== null);
  excludedIds.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return { references, exclusionKey: createHash("sha256").update(excludedIds.join(",")).digest("hex") };
}

function imageReference(value) {
  return typeof value?.imageUrl === "string" && value.imageUrl.length <= 2048 &&
    Boolean(drivePhotoPreview(value.imageUrl).driveViewer);
}

function orderPhotoReference(value) {
  return typeof value?.orderId === "string" && id.test(value.orderId) && typeof value.itemId === "string" &&
    id.test(value.itemId) && imageReference(value);
}

async function loadCatalog(path, kind) {
  const catalog = JSON.parse(await readFile(path, "utf8"));
  const reference = kind === "products"
    ? value => typeof value?.productId === "string" && productId.test(value.productId) && imageReference(value)
    : orderPhotoReference;
  if (catalog?.version !== 1 || (catalog.kind ?? "orders") !== kind || !Array.isArray(catalog.references) ||
      !catalog.references.every(reference) || !Array.isArray(catalog.sheets)) throw Error("Invalid photo catalog.");
  if (kind === "products" && catalog.exclusionKey !== undefined &&
      (typeof catalog.exclusionKey !== "string" || !/^[a-f0-9]{64}$/.test(catalog.exclusionKey))) {
    throw Error("Invalid Product Master catalogue exclusion key.");
  }
  const photos = new Set(catalog.references.map(row => row.imageUrl));
  const used = new Set();
  let minimumFirstId = 1;
  for (const sheet of catalog.sheets) {
    if (!Number.isSafeInteger(sheet?.firstId) || sheet.firstId < minimumFirstId || !Array.isArray(sheet.urls) || sheet.urls.length < 1 || sheet.urls.length > tilesPerSheet ||
        typeof sheet.photo !== "string" || sheet.photo.length > 1_500_000 || !jpeg.test(sheet.photo)) {
      throw Error("Invalid Orders photo sheet.");
    }
    minimumFirstId = sheet.firstId + sheet.urls.length;
    for (const url of sheet.urls) {
      if (url === null) continue;
      if (!photos.has(url) || used.has(url)) throw Error("Invalid Orders photo reference.");
      used.add(url);
    }
  }
  if (photos.size && !used.size) throw Error("The Orders photo catalog has no readable images.");
  return { ...catalog, unavailable: photos.size - used.size };
}

export async function refreshPhotoCatalog(tool, path, fetcher = fetch, kind = "orders") {
  if (!isAbsolute(tool) || !isAbsolute(path)) throw Error("The photo catalog requires absolute paths.");
  if (kind !== "orders" && kind !== "products") throw Error("Invalid photo catalog type.");
  const productCatalog = kind === "products" ? await readProductReferences(fetcher) : undefined;
  const references = productCatalog?.references ?? await readReferences(fetcher);
  const urls = [...new Set(references.map(row => row.imageUrl))].sort();
  const work = await mkdtemp(join(dirname(path), ".order-photo-catalog-"));
  try {
    const previous = await loadCatalog(path, kind).catch(() => undefined);
    const previousUrls = previous && [...new Set(previous.references.map(row => row.imageUrl))].sort();
    const sheets = previous && previous.unavailable === 0 && previousUrls.length === urls.length &&
      previousUrls.every((url, index) => url === urls[index]) ? previous.sheets : await buildSheets(tool, work, urls, fetcher);
    if (urls.length && !sheets.length) throw Error("The Orders photo catalog has no readable images.");
    const draft = join(work, "catalog.json");
    await writeFile(draft, JSON.stringify({
      version: 1, ...(productCatalog ? { kind, exclusionKey: productCatalog.exclusionKey } : {}), references, sheets,
    }), { mode: 0o600 });
    await rename(draft, path);
    return { photos: sheets.reduce((total, sheet) => total + sheet.urls.filter(Boolean).length, 0), sheets: sheets.length };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function buildMovementSearchSheets(tool, urls, signal) {
  const work = await mkdtemp(join(tmpdir(), "stock-movement-search-"));
  const budget = AbortSignal.any([signal, AbortSignal.timeout(9_000)]);
  const request = { signal, budget, composeMs: 5_000 };
  try {
    // Prepare the sheets within the same download and compositor deadlines.
    const pending = [];
    for (let offset = 0; offset < urls.length; offset += tilesPerSheet) {
      pending.push(buildSheet(tool, work, urls.slice(offset, offset + tilesPerSheet), offset, fetch, request));
    }
    // Wait for the sheet tasks to stop writing before removing the temporary workspace.
    return (await Promise.allSettled(pending)).flatMap(result => {
      if (result.status === "rejected") throw result.reason;
      return result.value ? [result.value] : [];
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function buildSheets(tool, work, urls, fetcher) {
  const sheets = [];
  for (let offset = 0; offset < urls.length; offset += tilesPerSheet) {
    const sheet = await buildSheet(tool, work, urls.slice(offset, offset + tilesPerSheet), offset, fetcher);
    if (sheet) sheets.push(sheet);
  }
  return sheets;
}

async function buildSheet(tool, work, group, offset, fetcher, request) {
  const files = Array(group.length).fill(null);
  const output = join(work, `sheet-${offset}.jpg`);
  try {
    for (let first = 0; first < group.length; first += 8) {
      await Promise.all(group.slice(first, first + 8).map(async (url, index) => {
        const tile = first + index;
        const { preview } = drivePhotoPreview(url, 240);
        const source = movementAIPhotoSource(preview, 240, "production");
        const part = await movementAIPhotoPart(source, request?.budget ?? AbortSignal.timeout(10_000), fetcher).catch(() => undefined);
        // A failed download stays eligible for the next refresh.
        if (!part) return;
        const path = join(work, String(offset + tile));
        await writeFile(path, Buffer.from(part.image_url.url.split(",")[1], "base64"), { mode: 0o600 });
        files[tile] = path;
      }));
    }
    const manifest = files.flatMap((file, index) => file ? [{ file, id: String(offset + index + 1) }] : []);
    request?.signal.throwIfAborted();
    if (!manifest.length) return;
    const labels = JSON.parse(await execute(tool, [output], JSON.stringify(manifest), request?.composeMs ?? 15_000));
    const expected = new Set(manifest.map(tile => tile.id));
    if (!Array.isArray(labels) || labels.some(label => !expected.has(label))) throw Error("Invalid order sheet labels.");
    const rendered = new Set(labels);
    if (!rendered.size) return;
    const firstId = offset + 1;
    const photo = "data:image/jpeg;base64," + (await readFile(output)).toString("base64");
    return { firstId, urls: group.map((url, index) => rendered.has(String(firstId + index)) ? url : null), photo };
  } finally {
    await Promise.all([...files.filter(Boolean), output].map(path => rm(path, { force: true })));
  }
}

function indexedPhotos(sheets) {
  return new Map(sheets.flatMap(sheet => sheet.urls.flatMap((url, index) =>
    url ? [[String(sheet.firstId + index), url]] : [])));
}

export function orderCatalogMatches(value, sheets) {
  if (!Array.isArray(value?.ids) || value.ids.length > 12 ||
      value.ids.some(id => typeof id !== "string" || !/^[1-9][0-9]{0,14}$/.test(id))) {
    throw Error("Invalid OpenClaw order photo result.");
  }
  const photos = indexedPhotos(sheets);
  return [...new Set(value.ids)].flatMap(id => photos.has(id) ? [photos.get(id)] : []);
}

export function productCatalogMatches(value, sheets) {
  if (!Array.isArray(value?.matches) || value.matches.length > 12 ||
      value.matches.some(match => typeof match?.id !== "string" || !/^[1-9][0-9]{0,14}$/.test(match.id) ||
        !Number.isInteger(match.score) || match.score < 0 || match.score > 100)) {
    throw Error("Invalid OpenClaw Product Master scores.");
  }
  const photos = indexedPhotos(sheets);
  return value.matches.flatMap(({ id, score }) => {
    const url = photos.get(id);
    return url && score >= 40 ? [{ id, url, score }] : [];
  });
}

export function createPhotoCatalog(tool, path, kind = "orders") {
  if (!tool || !path || !isAbsolute(tool) || !isAbsolute(path) || !existsSync(tool)) return;
  let refreshing = false;
  let lastAttempt = 0;
  let cached;
  return async (expectedExclusionKey) => {
    const current = await stat(path).catch(() => undefined);
    if (current && (!cached || current.ino !== cached.inode || current.mtimeMs !== cached.mtime)) {
      cached = { inode: current.ino, mtime: current.mtimeMs, catalog: await loadCatalog(path, kind).catch(() => undefined) };
    }
    const catalog = current && cached?.catalog;
    const mismatched = expectedExclusionKey !== undefined && catalog?.exclusionKey !== expectedExclusionKey;
    if ((!catalog || mismatched || Date.now() - current.mtimeMs > maxAge) && !refreshing && Date.now() - lastAttempt > retryDelay) {
      refreshing = true;
      lastAttempt = Date.now();
      void execute(process.execPath, [fileURLToPath(import.meta.url), tool, path, kind], "", refreshLimit).catch(() => {
        console.warn(`The ${kind} photo catalog could not refresh.`);
      }).finally(() => { refreshing = false; });
    }
    if (!catalog) throw Error("The photo catalog is warming up.");
    return catalog;
  };
}

export { createPhotoCatalog as createOrderPhotoCatalog, refreshPhotoCatalog as refreshOrderPhotoCatalog };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  try {
    const kind = process.argv[4] ?? "orders";
    const result = await refreshPhotoCatalog(process.argv[2] ?? "", process.argv[3] ?? "", fetch, kind);
    console.log(`Prepared ${result.photos} ${kind} photos in ${result.sheets} sheets.`);
  } catch {
    process.exitCode = 1;
    console.error("Could not refresh the photo catalog.");
  }
}
