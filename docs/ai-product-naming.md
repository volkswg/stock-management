# AI product naming in production

The Create product dialog can suggest a Thai name from the saved order item
photo. Select the sparkles beside Product name to request a suggestion. When
enabled, the feature follows the app’s existing access policy.
The route reads the order item in a read-only transaction and uses the saved
Drive image. The action returns an editable draft. The usual Create and link
action saves the product.

## Prepare the connector

1. Run the production OpenClaw profile and Node 24 bridge on an always-on
   Mac or server. Use the [shared production tunnel](#shared-production-tunnel)
   when both product naming and movement identification are enabled.
2. Bind the OpenClaw gateway to loopback and enable its authenticated
   Chat Completions endpoint. Configure a dedicated agent with tools and
   external channels disabled, a vision-capable model, and URL images limited
   to Drive and its required image redirect host. Keep the gateway and
   dashboard on loopback. Use a dedicated OpenAI Platform project for the
   shared production feature and review its billing and limits before enabling
   it. [OpenClaw HTTP API](https://docs.openclaw.ai/gateway/openai-http-api)
3. Set the following on the bridge host. Use an owner-only directory for
   secrets and quota storage. Generate separate random 32-byte tokens encoded
   as 64 lowercase hex characters. The gateway token is used only on the host.

   | Bridge environment | Value |
   | --- | --- |
   | `STOCK_AI_BRIDGE_TOKEN_FILE` | Absolute path to the connector token file |
   | `STOCK_AI_GATEWAY_TOKEN_FILE` | Absolute path to the OpenClaw gateway token file |
   | `STOCK_AI_QUOTA_DB` | Absolute path to a persistent SQLite file in a private directory |
   | `STOCK_AI_BRIDGE_PORT` | Loopback listener port, default 8790 |
   | `STOCK_AI_GATEWAY_PORT` | Loopback OpenClaw port, default 19790 |
   | `STOCK_AI_DAILY_LIMIT` | Global request cap per UTC day, default 30 |
   | `STOCK_AI_MINUTE_LIMIT` | Global request cap per clock minute, default 4 |

   Start the bridge with `node tools/product-name-bridge.mjs`. Keep one bridge
   instance using that quota file. Run the offline connector test with
   `node --test tools/product-name-bridge.test.mjs`.

## Prepare Vercel

Use separate Production settings in the existing Stock Management project.
For the public rollout, set a path-specific POST rate limit at the
Vercel firewall where available. The bridge also limits concurrent requests,
and charges each accepted model attempt against its persistent quota.

| Vercel environment | Value |
| --- | --- |
| `STOCK_PRODUCT_NAME_ENABLED` | Set `true` only during the feature rollout |
| `STOCK_PRODUCT_NAME_ORIGIN` | Exact HTTPS origin of the canonical app, without a trailing slash |
| `STOCK_PRODUCT_NAME_URL` | HTTPS bridge URL ending in `/product-drafts/live` |
| `STOCK_PRODUCT_NAME_ALLOW_QUICK_TUNNEL` | Set `true` temporarily to accept the production Quick Tunnel |
| `STOCK_PRODUCT_NAME_TOKEN` | The bridge token, stored as a Production Secret |

Use a synthetic order in isolated staging to verify a real Drive photo,
optional details, a Thai result, manual entry after failure, and quota
exhaustion. Check that a changed photo returns a refresh message and that the
suggestion fills the editable Product name field without saving it. Create and
link still saves the product. Follow the
[application release procedure](database-migration.md#cloud-application-only-release)
for the exact reviewed source, then do a separately authorized release check
on the intended host. To disable the feature, stop the dedicated bridge for
immediate isolation and redeploy with `STOCK_PRODUCT_NAME_ENABLED=false`.

## Shared production tunnel

Run the two production bridges on the Mac with the port settings below. Each
bridge uses its own connector token and quota database. The OpenClaw gateway
and dashboard stay on loopback.

| Bridge | Mac port setting | Vercel Production URL |
| --- | --- | --- |
| Product naming | `STOCK_AI_BRIDGE_PORT=8791` | `STOCK_PRODUCT_NAME_URL=https://<tunnel-host>/product-drafts/live` |
| Movement identification | `STOCK_MOVEMENT_AI_PORT=8793` | `STOCK_MOVEMENT_AI_URL=https://<tunnel-host>/movement-suggestions` |

Start the router, then start one Cloudflare Quick Tunnel pointing to it.

```sh
node tools/shared-ai-tunnel-router.mjs
```

```sh
cloudflared tunnel --url http://127.0.0.1:8794
```

Run each command in its own terminal or under the Mac's process supervisor.
The router forwards the named AI POST paths. Each bridge checks its own
token. Set both Vercel Production URLs to the issued hostname and keep the two
production tokens in their existing secret settings. Make both URL updates
before redeploying so the app switches them together.

If the Quick Tunnel gets a new hostname, update both URLs and redeploy.
Both features depend on the Mac and the shared tunnel being online. A named
Cloudflare Tunnel can point to the same router for a stable hostname.
[Cloudflare Quick Tunnel behavior](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

Run the local routing checks with
`node --test tools/shared-ai-tunnel-router.test.mjs`. During a cutover, use
synthetic photos to verify both feature responses and check that each path
rejects the other feature's token before retiring the previous tunnels.

## Search Orders by photo

Select **Search by photo** beside the Orders list search field and upload a
product image. Inventra reads the photo for codes and other clues, searches
saved order items, and compares up to five shortlisted item photos. A single
exact product code skips comparison. Each suggested order lists the item that
matched. Clear the photo to return to the text search and its filters.

Deploy the updated Mac router, Movement AI bridge and photo helper before
enabling this feature with `STOCK_ORDER_IMAGE_SEARCH_ENABLED=true` in Vercel.
The app derives `/order-photo-search` from the configured Movement AI URL.
Both features share the existing tunnel, access token and call quota. The
user-selected image is sent in the search request for comparison.

### Mac visual index

When configured, Orders also compares the uploaded image against active saved
order-item photos using Apple Vision on the Mac. It shows up to twelve distinct
orders as **Likely match**, with the item thumbnail to check. Products without
names or codes are eligible. An order found by both searches appears once, with
the model's result first. Visual comparisons use no OpenClaw calls.

Use the reviewed source on the Mac with Swift and Node.js 24. Create an
owner-only directory and build and seed the index before enabling the worker:

```sh
index_dir="$HOME/Library/Application Support/Inventra/order-photo-index"
install -d -m 700 "$index_dir"
swiftc -O -o "$index_dir/order-photo-index" tools/order-photo-index.swift
node tools/order-photo-index.mjs "$index_dir/order-photo-index" "$index_dir/index.json"
```

Install the bridge and its photo and index helpers with their repository paths
intact, including `src/shared/lib/drive-photo-preview.ts`. Set
`STOCK_ORDER_PHOTO_INDEX_TOOL` (the compiled executable) and
`STOCK_ORDER_PHOTO_INDEX_PATH` (the index JSON) to their absolute paths on the
production Mac worker. Restart only that worker using its existing port and
credentials. The same authenticated Orders route works over the existing
tunnel. The Vercel app checks returned references against current orders and
photos before displaying them. Preview continues to use its synthetic
text and comparison flow.

Search requests refresh an index older than twenty minutes in the background.
The Mac keeps the latest complete index of available photos and retries
unreadable Drive thumbnails on a later refresh. The index contains compact
image features and order/item references. Temporary thumbnails are removed
after each refresh, and uploads are passed to Vision from memory. If the index
is unavailable, the existing model search continues.

## Movement identification preview

Movement Detail offers **Suggest with AI** for synthetic movement and
catalogue fixtures in the protected movement-AI UAT preview. It reads a saved
movement photo, looks for a visible product code, then compares up to five
candidate photos only when needed. Results are suggestions. The usual
**Link product** action is the only save, and the preview does not allow
stock posting, LINE events, or uploads. The UAT preview uses only those synthetic records.

Run the independent Mac sidecar with `node tools/movement-ai-bridge.mjs`. Use
the existing UAT OpenClaw gateway, a distinct connector token, and a private
SQLite file separate from product naming. Configuration uses
`STOCK_MOVEMENT_AI_TOKEN_FILE`, `STOCK_MOVEMENT_AI_GATEWAY_TOKEN_FILE`,
`STOCK_MOVEMENT_AI_QUOTA_DB`, `STOCK_MOVEMENT_AI_PORT` (8792), and
`STOCK_MOVEMENT_AI_GATEWAY_PORT` (19790). `STOCK_MOVEMENT_AI_DAILY_LIMIT`
(default 30, UTC) and `STOCK_MOVEMENT_AI_MINUTE_LIMIT` (default 4) count
model attempts, not button clicks. A comparison can consume two calls.
The preview injects only deployment-scoped `STOCK_PREVIEW_MOVEMENT_AI_URL`
(the dedicated HTTPS `/movement-suggestions` endpoint) and
`STOCK_PREVIEW_MOVEMENT_AI_TOKEN`, with
`STOCK_UAT_HOSTED_BROWSER=reviewed-preview-movement-ai-uat-v1`. No project-wide
or production credentials are needed. Test usage is shown when the gateway reports
token counts. An exact SKU uses one call, and a reused in-memory result uses none.

The synthetic UAT set contains a readable red chair SKU, a blue folding chair
without text, an unlisted object and an unclear photo. The last two should
normally say **No match. Search manually.** These illustrations establish the workflow,
not real-world accuracy. Real test photos must be user-approved and added to
the scoped UAT fixtures. No live provider calls are required for offline checks.


### Production activation

Enable only the reviewed production build on the canonical Inventra origin.
The connector uses `STOCK_MOVEMENT_AI_ENABLED=true`, `STOCK_MOVEMENT_AI_ORIGIN`,
`STOCK_MOVEMENT_AI_URL` (HTTPS `/movement-suggestions`) and a dedicated
`STOCK_MOVEMENT_AI_TOKEN` stored as a Production Secret. Set
`STOCK_MOVEMENT_AI_ALLOW_QUICK_TUNNEL=true` only while using a temporary
hostname. Use a distinct connector token for each environment and feature.

Run a separate Mac sidecar with `STOCK_MOVEMENT_AI_ENVIRONMENT=production` and
its own persistent quota database. Keep the daily cap at 30 **model calls**
unless reviewed separately. Production reads real saved Drive thumbnails and
active catalog candidates only. It returns no suggestion if the text/SKU
lookup finds no candidate rather than comparing arbitrary catalog photos.
The Link product action still owns the write. Preserve settings
and keep LINE running. Before activation, verify preview/production route
separation, rejected requests, the source binding and the exact app rollback.
Do not verify by sending live photos to the model.


### Movement AI download and engine failures

The movement sidecar now downloads the approved Drive thumbnails before it
starts an OpenClaw request. It retries a transient image download once, follows
only the existing two Google image hosts, and checks image type and size.
A failed download does not reserve a model call. The sidecar does not retry
model calls, including ambiguous timeouts. Inventra distinguishes Drive photo
failures from engine rejections/timeouts, the bridge being unreachable, and
quota limits. Error responses expose only a safe reason, step and engine HTTP
status when known, never raw provider text or photo links.

The Mac release must install both `tools/movement-ai-bridge.mjs` and
`tools/movement-ai-photos.mjs`. Restart only the movement-sidecar instance with
its existing port, credential files and quota database. No tunnel, LINE or
database change is needed. Use a fake image fetch and fake gateway for checks.
