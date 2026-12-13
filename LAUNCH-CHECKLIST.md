# Quiet Ledger Deployment Checklist (`v1.4.1`)

## Safe Default Configuration

- `wrangler.jsonc` ships with `"workers_dev": false`, `"preview_urls": false`, and `SALES_MODE="closed"` so accidental deployments never open live billing endpoints.
- `wrangler.launch.jsonc` provides the `"workers_dev": true` free-tier template. Set `PUBLIC_ORIGIN=https://quiet-ledger-x402.<subdomain>.workers.dev` and your Base Mainnet `PAY_TO` address before deploying with Wrangler.

## Operational Safety Guardrails

1. **Free-Tier Budget Caps**: Default launch settings enforce `DAILY_REQUEST_LIMIT=4000` (split into free/paid Durable Object buckets) and `FREE_CREDIT_BUDGET=800`, reserving `3.00` credits per PayAI settlement attempt (`SOFT_ATTEMPTS=240`, `HARD_ATTEMPTS=320`).
2. **Optional Dual-Facilitator Free Cap (`FACILITATOR_MODE`)**: Defaults safely to `payai`. When `FACILITATOR_MODE=cdp` or `auto` is enabled with `CDP_API_KEY_ID` and `CDP_API_KEY_SECRET`, a strict SQLite monthly cap (`<= 950` CDP settlements per UTC month) automatically falls back to `payai` so free-tier overage is prevented.
3. **Pre-Settlement Input Validation**: Invalid JSON, schema-failing parameters, and internal/reserved domains return `HTTP 400` before calling any facilitator and are never billed.
4. **Zero-DO Static Discovery**: `/`, `/llms.txt`, `/llms-full.txt`, `/robots.txt`, `/icon.svg`, `/favicon.ico`, `/.well-known/mcp.json`, `/.well-known/mcp/server-card.json`, `/server.json`, `/.well-known/mcp-registry-auth`, `/.well-known/x402`, `/.well-known/x402.json`, `/catalog`, `/openapi.json`, `/.well-known/agent.json`, and `/.well-known/agent-card.json` bypass Durable Object SQLite completely.
5. **Verification**: Run `npm run typecheck`, `npm test`, `node scripts/smoke-live.mjs --local`, and (after deployment) `node scripts/smoke-live.mjs https://quiet-ledger-x402.<subdomain>.workers.dev`.
