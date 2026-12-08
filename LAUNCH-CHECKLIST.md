# Quiet Ledger Deployment Checklist

## Safe Default Configuration

- `wrangler.jsonc` ships with `"workers_dev": false`, `"preview_urls": false`, and `SALES_MODE="closed"` so accidental deployments never open live billing endpoints.
- `wrangler.launch.jsonc` provides the `"workers_dev": true` free-tier template. Set `PUBLIC_ORIGIN=https://quiet-ledger-x402.<subdomain>.workers.dev` and your Base Mainnet `PAY_TO` address before deploying with Wrangler.

## Operational Safety Guardrails

1. **Free-Tier Budget Caps**: Default launch settings enforce `DAILY_REQUEST_LIMIT=4000` (split into free/paid Durable Object buckets) and `FREE_CREDIT_BUDGET=800`, reserving `3.00` credits per settlement attempt (`SOFT_ATTEMPTS=240`, `HARD_ATTEMPTS=320`).
2. **Pre-Settlement Input Validation**: Invalid JSON, schema-failing parameters, and internal/reserved domains return `HTTP 400` before calling the facilitator and are never billed.
3. **Zero-DO Static Discovery**: `/`, `/llms.txt`, `/robots.txt`, `/icon.svg`, `/.well-known/mcp.json`, `/.well-known/mcp-registry-auth`, `/.well-known/x402`, `/catalog`, `/openapi.json`, and `/.well-known/agent.json` bypass Durable Object SQLite completely.
4. **Verification**: Run `npm run typecheck`, `npm test`, and `node scripts/smoke-live.mjs https://quiet-ledger-x402.<subdomain>.workers.dev` after every deployment.
