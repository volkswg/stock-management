# AI product naming in production

The Create product dialog can suggest a Thai name from the saved order item
photo. When enabled, the feature follows the app’s existing access policy.
The route reads the order item in a read-only transaction and uses the saved
Drive image. The action returns an editable draft. The usual Create and link
action saves the product.

## Prepare the connector

1. Run the production OpenClaw profile and Node 24 bridge on an always-on
   Mac or server. For the initial rollout without a domain, run a separate
   Quick Tunnel with `cloudflared tunnel --url http://127.0.0.1:8790`.
   If it restarts with a new hostname, update the Production connector URL
   in Vercel and redeploy. For a stable hostname, configure a named Cloudflare
   Tunnel and route only `/product-drafts/live` to the loopback bridge.
   Supervise all three processes.
   [Quick Tunnel behavior](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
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
| `STOCK_PRODUCT_NAME_ALLOW_QUICK_TUNNEL` | Set `true` temporarily to accept the separate production bridge’s Quick Tunnel |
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
