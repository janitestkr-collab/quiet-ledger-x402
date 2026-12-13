import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { endpoints, checkRegistry } from "../src/endpoints/index.ts";
import { agentCard, mcpManifest, llmsText, rootJson, formatUsd, landingHtml } from "../src/discovery.ts";
import { catalog, openApi, bazaarMcp, productSchema } from "../src/protocol.ts";
import { canonical } from "../src/product.ts";
import { matches } from "../src/schema.ts";

const origin = "https://seller.test", payTo = "0x" + "1".repeat(40);
const names = ["guard_agent_input", "audit_x402_challenge", "parse_table_deadline", "check_base_wallet_readiness",
  "verify_base_tx_settlement", "audit_domain_dns", "diligence_x402_seller", "analyze_kr_notice_intel",
  "check_base_token_diligence", "reconcile_base_usdc_flow"];

test("ten unique endpoint/tool identities, exact prices, call examples and schemas agree across free discovery", async () => {
  assert.deepEqual(endpoints.map(e => e.toolName), names);
  const card = agentCard(endpoints, origin, payTo);
  const manifest = mcpManifest(endpoints, origin, payTo);
  const root = rootJson(endpoints, origin, payTo);
  const spec = await openApi(endpoints, origin).json();
  const guide = llmsText(endpoints, origin, payTo);
  const html = landingHtml(endpoints, origin, payTo);
  const items = catalog(endpoints, origin, payTo).items;
  assert.equal(manifest.toolCount, 12);
  assert.equal(manifest.tools.filter(t => t.pricing === "free").length, 2);
  assert.equal(items.length, 10);
  assert.equal(card.skills.length, 10);
  assert.equal(spec.info.version, card.version);
  assert.equal(manifest.version, card.version);
  assert.match(html, /2 free \+ 10 paid/);
  assert.match(guide, /12-tool/);
  for (const [i, e] of endpoints.entries()) {
    const op = spec.paths[e.path][e.method.toLowerCase()], skill = card.skills[i], meta = manifest.tools[i + 2];
    const item = items[i], info = item.extensions.bazaar.info;
    const mcp = bazaarMcp(e, names[i]).info;
    assert.equal(op.operationId, skill.id);
    assert.equal(op["x-mcp-tool"], names[i]);
    assert.equal(skill.endpoint.mcpTool, names[i]);
    assert.equal(meta.name, names[i]);
    assert.equal(root.endpoints[i].mcpTool, names[i]);
    assert.equal(skill.endpoint.method, e.method);
    assert.equal(skill.endpoint.url, item.resource);
    assert.equal(item.accepts[0].amount, e.priceMicro);
    assert.equal(meta.priceMicro, e.priceMicro);
    assert.equal(skill.endpoint.priceMicroUsdc, e.priceMicro);
    assert.equal(op["x-payment-info"].price.amount, String(Number(e.priceMicro) / 1e6));
    assert.deepEqual(meta.inputSchema, e.input);
    assert.deepEqual(skill.inputSchema, e.input);
    assert.deepEqual(meta.exampleInput, e.exampleInput);
    assert.deepEqual(skill.exampleInput, e.exampleInput);
    assert.deepEqual(op["x-example-input"], e.exampleInput);
    assert.deepEqual(info.input.body ?? info.input.queryParams, e.exampleInput);
    assert.ok(matches(e.input, e.exampleInput));
    e.validateInput?.(e.exampleInput);
    assert.ok(matches(productSchema(e), info.output.example));
    assert.deepEqual(mcp.output, info.output);
    assert.equal(info.output.example.provenance.sha256,
      createHash("sha256").update(JSON.stringify(canonical(info.output.example.data))).digest("hex"));
    const section = guide.split("### ").find(s => s.startsWith(e.name + " — "));
    assert.ok(section?.includes(origin + e.path));
    assert.ok(section.includes("- MCP: " + names[i]));
    assert.ok(section.includes(formatUsd(e.priceMicro)));
    assert.ok(section.includes(JSON.stringify(e.exampleInput)));
    assert.ok(section.includes(JSON.stringify(e.input)));
    assert.ok(html.includes(e.path) && html.includes(names[i]));
  }
});

test("duplicate or reserved tool names cannot silently hide a payable endpoint", () => {
  for (const toolName of [names[0], "quick_input_triage", "quick_x402_quote_check", "bad name"]) {
    assert.throws(() => checkRegistry([endpoints[0], { ...endpoints[1], toolName }]), /invalid_product/);
  }
});

test("published source, scripts and docs contain no private path, personal address or credential markers", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const paths = ["README.md", "SKILL.md", "LAUNCH-CHECKLIST.md", "package.json", "wrangler.jsonc", "wrangler.launch.jsonc"];
  for (const sub of ["src", "scripts", "examples"]) {
    const list = await readdir(path.join(root, sub), { recursive: true });
    paths.push(...list.filter(f => /\.(ts|mjs|ps1)$/.test(f)).map(f => path.join(sub, f)));
  }
  const sensitive = /(?:\b[a-z]:[\\/]Users[\\/]|(?:^|[\s"'(])[cf]:[\\/]|(?:research|wiki)\/|\u20a9|\b10\.\d+\.\d+\.\d+|\b192\.168\.|\b172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|BEGIN [\w ]*PRIVATE KEY|gh[pousr]_[\w-]{30,}|sk-[\w-]{30,}|AKIA[0-9A-Z]{16}|[\w.-]+@[\w.-]+\.[a-z]{2,}|(?:api_key|private_key|access_token|password)\s*[:=]\s*["'][^"'\s]{10,})/i;
  const flagged = [];
  for (const file of paths) {
    if (sensitive.test(await readFile(path.join(root, file), "utf8"))) flagged.push(file);
  }
  assert.deepEqual(flagged, []);
});

test("README.md lists Glama badge, each price, HTTP route and tool name exactly as shipped", async () => {
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("https://glama.ai/mcp/connectors/dev.workers.quiet-ledger-27a12e8884b5.quiet-ledger-x402/quiet-ledger/badges/score.svg"));
  for (const e of endpoints) {
    const rows = readme.split("\n").filter(s => s.startsWith("| `" + e.method + " " + e.path + "`"));
    assert.equal(rows.length, 1, e.path);
    assert.ok(rows[0].includes(e.toolName) && rows[0].includes(formatUsd(e.priceMicro)), `${e.path} mismatch in README.md`);
  }
});
