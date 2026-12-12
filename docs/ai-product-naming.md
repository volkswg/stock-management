# AI product naming in production

The Create product dialog can suggest a Thai name from the saved order item
photo. Select the sparkles beside Product name to request a suggestion. When
enabled, the feature follows the app’s existing access policy.
The route reads the order item in a read-only transaction and uses the saved
Drive image. The action returns an editable draft. The usual Create and link
action saves the product.

## AI environment variable names

Use `AI_PRODUCT_NAME_*` for product naming, `AI_MOVEMENT_*` for movement
identification and the shared model quota, and `AI_ORDER_PHOTO_*` for Orders
photo search. The Vercel settings are listed in `.env.example`. The Mac
settings below identify the worker ports, token files, and database or catalog paths.

Set `AI_FEATURE` in the Vercel environment. The value below enables all three features.

```json
{"movement":true,"product_name":true,"order_photo_search":true}
```

Use JSON booleans. Only keys set to `true` are enabled. Orders photo search
can be enabled independently while using the Movement bridge. An omitted feature
is disabled, and malformed JSON disables all three. Configure separate
Production and Preview values as needed and redeploy after changing them.

When `AI_FEATURE` is absent, existing per-feature switches continue to work.
For URLs, tokens, and Mac worker settings, a defined `AI_*` value takes
precedence over the previous `STOCK_*` name. Update Vercel and the Mac launch
configuration separately using the same values. Keep bridge tokens in their
existing secret stores and reuse the same Mac quota files. Deploy the
alias-aware code and verify the features before removing old variable names
from the environment.

The former `STOCK_AI_*` settings on the Mac belong to product naming. For
example, `STOCK_AI_BRIDGE_PORT` becomes `AI_PRODUCT_NAME_BRIDGE_PORT`.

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
   | `AI_PRODUCT_NAME_BRIDGE_TOKEN_FILE` | Absolute path to the connector token file |
   | `AI_PRODUCT_NAME_GATEWAY_TOKEN_FILE` | Absolute path to the OpenClaw gateway token file |
   | `AI_PRODUCT_NAME_QUOTA_DB` | Absolute path to a persistent SQLite file in a private directory |
   | `AI_PRODUCT_NAME_BRIDGE_PORT` | Loopback listener port, default 8790 |
   | `AI_PRODUCT_NAME_GATEWAY_PORT` | Loopback OpenClaw port, default 19790 |
   | `AI_PRODUCT_NAME_DAILY_LIMIT` | Global request cap per UTC day, default 30 |
   | `AI_PRODUCT_NAME_MINUTE_LIMIT` | Global request cap per clock minute, default 4 |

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
| `AI_PRODUCT_NAME_ORIGIN` | Exact HTTPS origin of the canonical app, without a trailing slash |
| `AI_PRODUCT_NAME_URL` | HTTPS bridge URL ending in `/product-drafts/live` |
| `AI_PRODUCT_NAME_ALLOW_QUICK_TUNNEL` | Set `true` temporarily to accept the production Quick Tunnel |
| `AI_PRODUCT_NAME_TOKEN` | The bridge token, stored as a Production Secret |
| `AI_PRODUCT_NAME_PREVIEW_URL` | HTTPS Quick Tunnel for the isolated product naming preview |
| `AI_PRODUCT_NAME_PREVIEW_TOKEN` | The separate preview bridge token, scoped to the preview deployment |

Use a synthetic order in isolated staging to verify a real Drive photo,
optional details, a Thai result, manual entry after failure, and quota
exhaustion. Check that a changed photo returns a refresh message and that the
suggestion fills the editable Product name field without saving it. Create and
link still saves the product. Follow the
[application release procedure](database-migration.md#cloud-application-only-release)
for the exact reviewed source, then do a separately authorized release check
on the intended host. To disable the feature, stop the dedicated bridge for
immediate isolation and redeploy with `product_name` set to `false` in `AI_FEATURE`.

## Shared production tunnel

Run the two production bridges on the Mac with the port settings below. Each
bridge uses its own connector token and quota database. The OpenClaw gateway
and dashboard stay on loopback.

The naming bridge downloads the saved Drive thumbnail using the same bounded
photo loader as Movement and sends the image bytes to the `main` OpenClaw
agent. The production gateway has more than one agent and requires an explicit
agent in naming requests. Install
`tools/product-name-bridge.mjs` and `tools/movement-ai-photos.mjs` together.
An unsuccessful Drive download does not use a naming model-call slot.

| Bridge | Mac port setting | Vercel Production URL |
| --- | --- | --- |
| Product naming | `AI_PRODUCT_NAME_BRIDGE_PORT=8791` | `AI_PRODUCT_NAME_URL=https://<tunnel-host>/product-drafts/live` |
| Movement identification | `AI_MOVEMENT_BRIDGE_PORT=8793` | `AI_MOVEMENT_URL=https://<tunnel-host>/movement-suggestions` |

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
product image. The Mac sends the upload and numbered sheets of saved Drive
item photos to OpenClaw. OpenClaw compares the photos and selects likely
matches. Items without product names or codes are eligible. Inventra verifies
the returned order, item, and photo references before displaying up to twelve
orders to review.

Set `order_photo_search` to `true` in `AI_FEATURE` to enable Orders photo search. The app
derives the authenticated `/order-photo-search` route from `AI_MOVEMENT_URL`
in production and from `AI_MOVEMENT_PREVIEW_URL` in the isolated preview.
Production Orders photo search explicitly selects the `main` OpenClaw agent.
Orders and Movement share the existing tunnel,
access token, and model call quota. Each batch of up to seven sheets uses one
model call. Every available sheet is submitted when the search fits the
remaining quota. The app reports unavailable photos and refuses to start a
partial search if the quota cannot cover every batch. The isolated Preview
continues to use its existing synthetic OpenClaw search flow.

### Prepare the saved photo catalog

Use the reviewed source on the Mac with Swift and Node.js 24. Create an
owner-only directory and prepare the sheets before switching the worker:

```sh
catalog_dir="$HOME/Library/Application Support/Inventra/order-photo-catalog"
install -d -m 700 "$catalog_dir"
swiftc -O -o "$catalog_dir/order-photo-sheet" tools/order-photo-sheet.swift
node tools/order-photo-catalog.mjs "$catalog_dir/order-photo-sheet" "$catalog_dir/catalog.json"
```

Install the bridge and its helpers with their repository paths intact,
including `src/shared/lib/drive-photo-preview.ts`. Set
`AI_ORDER_PHOTO_SHEET_TOOL` and `AI_ORDER_PHOTO_CATALOG_PATH` to the
absolute paths of the sheet compositor and catalog on the production Mac
worker. Use the existing port, credential files, and quota database. Switch
the Mac worker and Vercel app together so they use the same request protocol.

The catalog stores compressed photo sheets and order-item references in the
owner-only directory. The compositor places and labels thumbnails. OpenClaw
does the photo comparison. Temporary individual thumbnails are removed after
each refresh. Searches refresh the catalog in the background after twenty
minutes, reuse sheets when the photo URLs are stable, and retry unreadable
Drive photos on a later refresh.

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
`AI_MOVEMENT_BRIDGE_TOKEN_FILE`, `AI_MOVEMENT_GATEWAY_TOKEN_FILE`,
`AI_MOVEMENT_QUOTA_DB`, `AI_MOVEMENT_BRIDGE_PORT` (8792), and
`AI_MOVEMENT_GATEWAY_PORT` (19790). The bridge defaults to
`AI_MOVEMENT_ENVIRONMENT=preview`. `AI_MOVEMENT_DAILY_LIMIT`
(default 30, UTC) and `AI_MOVEMENT_MINUTE_LIMIT` (default 4) count
model attempts, not button clicks. A comparison can consume two calls.
The preview injects only deployment-scoped `AI_MOVEMENT_PREVIEW_URL`
(the dedicated HTTPS `/movement-suggestions` endpoint) and
`AI_MOVEMENT_PREVIEW_TOKEN`, with
`STOCK_UAT_HOSTED_BROWSER=reviewed-preview-movement-ai-uat-v1`. Set
`AI_MOVEMENT_UAT_ORIGIN` when running the browser check against that preview. No project-wide
or production credentials are needed. Test usage is shown when the gateway reports
token counts. An exact SKU uses one call, and a reused in-memory result uses none.

The synthetic UAT set contains a readable red chair SKU, a blue folding chair
without text, an unlisted object and an unclear photo. The last two should
normally say **No match. Search manually.** These illustrations establish the workflow,
not real-world accuracy. Real test photos must be user-approved and added to
the scoped UAT fixtures. No live provider calls are required for offline checks.


### Production activation

Enable only the reviewed production build on the canonical Inventra origin.
Set `movement` to `true` in `AI_FEATURE`. The connector uses `AI_MOVEMENT_ORIGIN`,
`AI_MOVEMENT_URL` (HTTPS `/movement-suggestions`) and a dedicated
`AI_MOVEMENT_TOKEN` stored as a Production Secret. Set
`AI_MOVEMENT_ALLOW_QUICK_TUNNEL=true` only while using a temporary
hostname. Use a distinct connector token for each environment and feature.

Run a separate Mac sidecar with `AI_MOVEMENT_ENVIRONMENT=production` and
its own persistent quota database. Keep the daily cap at 30 **model calls**
unless reviewed separately. Exact saved-photo matches come first. If there are
fewer than three, OpenClaw compares the movement photo with the indexed Product
Master reference photos from every catalogue page. It scores candidates on the
same scale across batches, and Inventra shows the three strongest plausible
matches when available.
The existing text and SKU lookup is available after a visual miss. The result
shows if some indexed photos were unavailable. All visual batches must fit the
remaining model quota before the worker starts the search.

Prepare the Product Master index with the existing sheet compositor and save it
beside the Orders index on the Mac. Use the filename `movement-product-photos.json`.
Run this with the reviewed Mac worker files before activating the new Vercel build.

```sh
node tools/order-photo-catalog.mjs "$catalog_dir/order-photo-sheet" "$catalog_dir/movement-product-photos.json" products
```

The Product Master index refreshes in the background through the existing
paginated product list. The app verifies that a suggested product is active and
still uses the indexed image before showing it.

The Link product action still owns the write. Preserve settings
and keep LINE running. Before activation, verify preview/production route
separation, rejected requests, the source binding and the exact app rollback.
Do not verify by sending live photos to the model.

### Movement model and thinking level

Production Movement requests target the `inventra-movement` OpenClaw agent.
Set that agent's model to `openai/gpt-6.2-sol` and `thinkingDefault` to
`high` before switching the Mac worker. The agent inherits the profile's
shared provider authentication.

For an existing Movement agent, use the `stock-prod` profile and the same
state and config path as its gateway. Validate the model override with
`--dry-run` before applying it.

```sh
openclaw --profile stock-prod config set agents.entries.inventra-movement.model openai/gpt-6.2-sol
```

For a new setup, verify that `main` is the current default and that the
`inventra-movement` ID is available before creating the agent.

```sh
openclaw --profile stock-prod config set --batch-json '[
  {"path":"agents.entries.main.default","value":true},
  {"path":"agents.entries.inventra-movement","value":{"name":"Inventra Movement","model":"openai/gpt-6.2-sol","thinkingDefault":"high"}}
]'
```

Confirm both agents are listed and the local gateway is ready before switching
the Movement worker. Its higher output budget includes reasoning tokens. Each
attempt still uses one model-call slot.

Production Product Master photo comparison allows up to 40 seconds per OpenClaw
call. The Mac tunnel router allows 53 seconds for the Movement route, including
photo preparation. Vercel allows 55 seconds for the remote comparison and
57 seconds for the full search within a 60-second function limit. Update the Mac
worker and tunnel router together with the Vercel app when changing these limits.

### Movement AI download and engine failures

The movement sidecar now downloads the approved Drive thumbnails before it
starts an OpenClaw request. It retries a transient image download once, follows
only the existing two Google image hosts, and checks image type and size.
A failed download does not reserve a model call. The sidecar does not retry
model calls, including ambiguous timeouts. Inventra distinguishes Drive photo
failures from engine rejections/timeouts, the bridge being unreachable, and
quota limits. Error responses expose only a safe reason, step and engine HTTP
status when known, never raw provider text or photo links.

### Find unlinked movements from Product Master

Open an active Product Master record with a saved Drive reference photo and
choose **Find matching movements** under **Linked movement items**. The bridge
compares up to 100 unlinked movement photos per page. **Search more** checks the
next page and keeps the ranked suggestions. Each page with readable candidates
uses one call from the Movement AI quota, including pages that use up to three photo
sheets. Suggestions and the review dialog show the movement item's quantity.

Choose **Review match** to see the photos and confirm the link. Inventra checks
that the movement is still unlinked and its revision still matches the
suggestion. Later searches for that product use its main photo and up to two
distinct photos from currently linked movements. Unlinking an item removes its
photo from the eligible angles unless another current link shares it.

Roll out the Vercel application, `tools/movement-ai-bridge.mjs`,
`tools/order-photo-catalog.mjs`, and `tools/shared-ai-tunnel-router.mjs` together.
The existing Mac sheet compositor, Movement feature flag, and tunnel route serve
this search.

The Mac release must install both `tools/movement-ai-bridge.mjs` and
`tools/movement-ai-photos.mjs`. Restart only the movement-sidecar instance with
its existing port, credential files and quota database. No tunnel, LINE or
database change is needed. Use a fake image fetch and fake gateway for checks.
