import assert from "node:assert/strict";
import test from "node:test";
import { maxMovementPhotoBytes, movementAIPhotoPart, movementAIPhotoSource } from "./movement-ai-photos.mjs";

const signal = () => new AbortController().signal;
const source = movementAIPhotoSource("https://drive.google.com/thumbnail?id=Synthetic&sz=w800", 800, "production");
const png = Buffer.from("89504e470d0a1a0a00", "hex");
const image = () => new Response(png, { headers: { "Content-Type": "image/png" } });

test("bounded Drive timeout is retried once before returning image bytes", async () => {
  let attempts = 0;
  const result = await movementAIPhotoPart(source, signal(), async () => {
    if (++attempts === 1) throw new DOMException("Synthetic image timeout", "TimeoutError");
    return image();
  });
  assert.equal(attempts, 2);
  assert.equal(result.image_url.url, `data:image/png;base64,${png.toString("base64")}`);
  attempts = 0;
  await assert.rejects(movementAIPhotoPart(source, signal(), async () => {
    attempts++;
    throw new DOMException("Synthetic image timeout", "TimeoutError");
  }), { code: "photo_download_timeout" });
  assert.equal(attempts, 2);
});

test("HTTP permissions, unsupported formats and oversized responses fail without a retry", async () => {
  for (const [reply, code] of [
    [() => new Response(null, { status: 403 }), "photo_unavailable"],
    [() => new Response("<html>", { headers: { "Content-Type": "text/html" } }), "photo_invalid"],
    [() => new Response("not a png", { headers: { "Content-Type": "image/png" } }), "photo_invalid"],
    [() => new Response(Buffer.alloc(maxMovementPhotoBytes + 1), { headers: { "Content-Type": "image/png" } }), "photo_too_large"],
  ]) {
    let attempts = 0;
    await assert.rejects(movementAIPhotoPart(source, signal(), async () => { attempts++; return reply(); }), { code });
    assert.equal(attempts, 1);
  }
});

test("redirects stay on the existing Google allowlist and an abandoned request is not retried", async () => {
  let visits = [];
  const result = await movementAIPhotoPart(source, signal(), async url => {
    visits.push(url.hostname);
    if (visits.length === 1) return Response.redirect("https://lh3.googleusercontent.com/synthetic");
    return image();
  });
  assert.deepEqual(visits, ["drive.google.com", "lh3.googleusercontent.com"]);
  assert.match(result.image_url.url, /^data:image\/png;base64,/);
  visits = [];
  await assert.rejects(movementAIPhotoPart(source, signal(), async url => {
    visits.push(url.hostname);
    return Response.redirect("https://unapproved.invalid/example");
  }), { code: "photo_unavailable" });
  assert.deepEqual(visits, ["drive.google.com"]);
  const client = new AbortController();
  let attempts = 0;
  await assert.rejects(movementAIPhotoPart(source, client.signal, async () => {
    attempts++;
    client.abort();
    throw new Error("Synthetic cancelled fetch");
  }), { name: "AbortError" });
  assert.equal(attempts, 1);
});
