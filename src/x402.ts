import type { Endpoint } from "./endpoints/index.ts";
import { buildCdpJwt } from "./cdp-auth.ts";
import {
  CdpMonthlyCapReached,
  cdpMonthlyUsage,
  Closed,
  checkBudget,
  checkFreeTier,
  purchase,
  reserve,
  reserveCdp,
  usage,
  RESERVE_CENTI,
  type salesConfig
} from "./guards.ts";
import { canonical, prepare, receiptKey, reopen, seal } from "./product.ts";
import { address, BASE, bazaar, CDP_BASE, CDP_HOST, encode, hash32, json, PAYAI, resource, seconds, terms } from "./protocol.ts";
import { matches, record } from "./schema.ts";
import { complete, count, digest } from "./telemetry.ts";

export type Config = ReturnType<typeof salesConfig>;
export type FacilitatorProvider = "payai" | "cdp";
type Offer = ReturnType<typeof terms>;
type ResourceInfo = ReturnType<typeof resource>;
type PricedEndpoint = Endpoint & { toolName?: string };

function equal(a: unknown, b: unknown) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

export function parsePaymentObject(
  value: unknown,
  offer: Offer,
  item: ResourceInfo,
  discovery: Record<string, unknown>
) {
  if (!record(value) || value.x402Version !== 2 || !equal(value.accepted, offer) || !record(value.payload)) return;
  if (value.resource !== undefined && (!record(value.resource) || value.resource.url !== item.url)) return;
  const { authorization: a, signature } = value.payload;
  if (!record(a) || typeof signature !== "string" || !/^0x(?:[0-9a-fA-F]{2}){1,4096}$/.test(signature) ||
      typeof a.from !== "string" || !address.test(a.from) || typeof a.to !== "string" ||
      a.to.toLowerCase() !== offer.payTo.toLowerCase() || a.value !== offer.amount ||
      typeof a.nonce !== "string" || !hash32.test(a.nonce) || typeof a.validAfter !== "string" ||
      typeof a.validBefore !== "string" || !/^\d{1,12}$/.test(a.validAfter) || !/^\d{1,12}$/.test(a.validBefore)) return;
  const now = Math.floor(Date.now() / 1000);
  const starts = Number(a.validAfter);
  const ends = Number(a.validBefore);
  if (starts >= ends || starts > now + 30 || ends <= now || ends > now + seconds + 60) return;

  // Accept any valid object in client-echoed extensions.bazaar (e.g. info-only or normalized schema
  // from @x402/evm clients), while NEVER relaying client-supplied discovery metadata to PayAI.
  const hasBazaar = record(value.extensions) && Object.hasOwn(value.extensions, "bazaar");
  if (hasBazaar && !record((value.extensions as Record<string, unknown>).bazaar)) return;

  const authorization = {
    from: a.from,
    to: a.to,
    value: a.value,
    nonce: a.nonce,
    validAfter: a.validAfter,
    validBefore: a.validBefore
  };
  return {
    x402Version: 2 as const,
    resource: item,
    accepted: offer,
    payload: { signature, authorization },
    ...(hasBazaar ? { extensions: { bazaar: discovery } } : {})
  };
}

function parsePayment(header: string, offer: Offer, item: ResourceInfo, discovery: Record<string, unknown>) {
  if (header.length > 24_576) return;
  let value: unknown;
  try {
    const bytes = Uint8Array.from(atob(header), c => c.charCodeAt(0));
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch { return; }
  return parsePaymentObject(value, offer, item, discovery);
}

async function remote(path: string, body?: object, id?: string) {
  const response = await fetch(PAYAI + path, {
    method: body ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: {
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
      ...(id ? { "idempotency-key": id } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  if (response.status >= 300 && response.status < 400) throw new Closed("facilitator_redirect");
  const value: unknown = await response.json();
  if (!record(value)) throw new Closed("facilitator_unavailable");
  return { ok: response.ok, status: response.status, value };
}

async function remoteCdp(path: "/verify" | "/settle", body: object, config: Config, id?: string) {
  const f = config.facilitator;
  const fullPath = "/platform/v2/x402" + path;
  let jwt: string;
  try {
    jwt = await buildCdpJwt({
      apiKeyId: f.cdpKeyId,
      apiKeySecret: f.cdpKeySecret,
      requestMethod: "POST",
      requestHost: CDP_HOST,
      requestPath: fullPath
    });
  } catch {
    throw new Closed("facilitator_unavailable");
  }
  const response = await fetch(CDP_BASE + "/v2/x402" + path, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${jwt}`,
      ...(id ? { "idempotency-key": id } : {})
    },
    body: JSON.stringify(body)
  });
  if (response.status >= 300 && response.status < 400) throw new Closed("facilitator_redirect");
  const value: unknown = await response.json();
  if (!record(value)) throw new Closed("facilitator_unavailable");
  return { ok: response.ok, status: response.status, value };
}

export function selectFacilitator(config: Config, sql: SqlStorage, now = Date.now()): FacilitatorProvider {
  const f = config.facilitator;
  if (f.mode === "payai" || !f.cdpConfigured) return "payai";
  const used = cdpMonthlyUsage(sql, now).attempts;
  return used < f.cdpMonthlyCap ? "cdp" : "payai";
}

// A single instance belongs to a SalesLedger Durable Object. Every claim, including
// an in-flight or failed settlement, consumes one use before any asynchronous settlement I/O.
export class FreeTierCache {
  private snapshot?: { payTo: string; since: number; until: number; uses: number; low: boolean };
  private refreshing?: Promise<void>;
  private revision = 0;

  invalidate() {
    this.snapshot = undefined;
    this.revision++;
  }

  private async refresh(payTo: string) {
    const revision = this.revision;
    const since = Date.now();
    this.snapshot = undefined;
    const [credits, pricing] = await Promise.all([
      remote("/free-credits?payTo=" + encodeURIComponent(payTo) + "&network=" + encodeURIComponent(BASE)),
      remote("/pricing")
    ]);
    if (!credits.ok || !pricing.ok) throw new Closed("free_credit_unconfirmed");
    const now = Date.now();
    checkFreeTier(credits.value, pricing.value, payTo, now);
    const until = Math.min(since + 60_000, Date.parse(String(pricing.value.asOf)) + 120_000);
    if (until <= now) throw new Closed("pricing_stale");
    if (this.revision === revision) {
      const low = credits.value.status === "low";
      this.snapshot = { payTo, since, until, uses: low ? 1 : 10, low };
    }
  }

  async claim(payTo: string): Promise<boolean> {
    for (;;) {
      const s = this.snapshot;
      const now = Date.now();
      if (s && s.payTo === payTo && s.since <= now && now < s.until && s.uses > 0) {
        s.uses--;
        return s.low;
      }
      // All waiting requests share the refresh, then compete for its bounded uses.
      this.refreshing ??= this.refresh(payTo).finally(() => { this.refreshing = undefined; });
      await this.refreshing;
    }
  }
}

export type SettlementOutcome =
  | { kind: "settled"; product: Awaited<ReturnType<typeof prepare>>; receipt: { success: true; transaction: string; payer: string; network: string } }
  | { kind: "challenge"; error: string; failureReceipt?: { success: false; errorReason: string; transaction: string; network: string; payer: string } }
  | { kind: "conflict"; error: string }
  | { kind: "unavailable"; error: string };

export async function settleVerifiedPayment(params: {
  payment: NonNullable<ReturnType<typeof parsePaymentObject>>;
  e: PricedEndpoint;
  input: Record<string, unknown>;
  offer: Offer;
  item: ResourceInfo;
  config: Config;
  storage: DurableObjectStorage;
  key: CryptoKey;
  freeTier: FreeTierCache;
  methodTag: string;
}): Promise<SettlementOutcome> {
  const { payment, e, input, offer, item, config, storage, key, freeTier, methodTag } = params;
  const sql = storage.sql;
  const auth = payment.payload.authorization;
  const payer = auth.from.toLowerCase();
  const [nonceKey, requestKey, wallet] = await Promise.all([
    digest(key, ["nonce", BASE, payer, auth.nonce.toLowerCase()]),
    digest(key, ["request", methodTag, item.url, canonical(input), canonical(payment)]),
    digest(key, ["wallet", BASE, payer])
  ]);
  const prior = purchase(sql, nonceKey);
  const encryption = await receiptKey(payment.payload.signature);
  if (prior) {
    if (!prior.tx || !prior.sealed || prior.request_key !== requestKey) {
      return { kind: "conflict", error: "authorization_already_reserved" };
    }
    return {
      kind: "settled",
      product: await reopen(encryption, prior.sealed),
      receipt: { success: true, transaction: prior.tx, payer, network: BASE }
    };
  }

  let provider = selectFacilitator(config, sql);
  if (provider === "payai") checkBudget(sql, config.budget);
  const body = { x402Version: 2, paymentPayload: payment, paymentRequirements: offer };
  let verify;
  try {
    verify = provider === "cdp" ? await remoteCdp("/verify", body, config) : await remote("/verify", body);
  } catch (error) {
    if (provider === "payai") freeTier.invalidate();
    throw error;
  }
  if (verify.value.isValid === false && verify.status < 500 && verify.status !== 429) {
    return { kind: "challenge", error: "payment_invalid" };
  }
  if (!verify.ok || verify.value.isValid !== true ||
      (verify.value.payer !== undefined && String(verify.value.payer).toLowerCase() !== payer)) {
    if (provider === "payai") freeTier.invalidate();
    throw new Closed("verification_unconfirmed");
  }
  count(sql, e.path, "verify_ok", offer.amount);
  const product = await prepare(e, input);
  const sealed = await seal(encryption, product);

  if (provider === "cdp") {
    try {
      reserveCdp(storage, config.facilitator.cdpMonthlyCap, nonceKey, requestKey);
    } catch (err) {
      if (!(err instanceof CdpMonthlyCapReached)) throw err;
      // Concurrent request just hit the monthly free-tier cap (<=950): auto-fallback to PayAI.
      provider = "payai";
      checkBudget(sql, config.budget);
      const fallbackVerify = await remote("/verify", body);
      if (fallbackVerify.value.isValid === false && fallbackVerify.status < 500 && fallbackVerify.status !== 429) {
        return { kind: "challenge", error: "payment_invalid" };
      }
      if (!fallbackVerify.ok || fallbackVerify.value.isValid !== true ||
          (fallbackVerify.value.payer !== undefined && String(fallbackVerify.value.payer).toLowerCase() !== payer)) {
        freeTier.invalidate();
        throw new Closed("verification_unconfirmed");
      }
      const low = await freeTier.claim(config.payTo);
      if (low && usage(sql).attempts * RESERVE_CENTI < 70_000) {
        throw new Closed("unexplained_low_balance");
      }
      reserve(storage, config.budget, nonceKey, requestKey);
    }
  } else {
    const low = await freeTier.claim(config.payTo);
    if (low && usage(sql).attempts * RESERVE_CENTI < 70_000) {
      throw new Closed("unexplained_low_balance");
    }
    reserve(storage, config.budget, nonceKey, requestKey);
  }

  // A lost reply may have moved funds. The durable reservation survives every exit below.
  let settled;
  try {
    settled = provider === "cdp"
      ? await remoteCdp("/settle", body, config, nonceKey)
      : await remote("/settle", body, nonceKey);
  } catch {
    if (provider === "payai") freeTier.invalidate();
    count(sql, e.path, "settle_fail", offer.amount);
    return { kind: "unavailable", error: "settlement_unconfirmed" };
  }
  const s = settled.value;
  if (!settled.ok || s.success !== true || s.errorReason || s.network !== BASE || String(s.payer).toLowerCase() !== payer ||
      typeof s.transaction !== "string" || !hash32.test(s.transaction) || /^0x0{64}$/i.test(s.transaction) ||
      (s.amount !== undefined && s.amount !== offer.amount)) {
    if (provider === "payai") freeTier.invalidate();
    count(sql, e.path, "settle_fail", offer.amount);
    if (s.success === false && s.transaction === "" && settled.status < 500 && settled.status !== 429 &&
        (s.errorReason === "insufficient_funds" || s.errorReason === "insufficient_balance")) {
      return {
        kind: "challenge",
        error: "settlement_failed",
        failureReceipt: { success: false, errorReason: String(s.errorReason), transaction: "", network: BASE, payer }
      };
    }
    return { kind: "unavailable", error: "settlement_unconfirmed" };
  }
  complete(storage, e.path, nonceKey, s.transaction, wallet, offer.amount, sealed);
  return {
    kind: "settled",
    product,
    receipt: { success: true, transaction: s.transaction, payer, network: BASE }
  };
}

export async function sell(request: Request, e: PricedEndpoint, config: Config, storage: DurableObjectStorage,
    key: CryptoKey, freeTier: FreeTierCache, readInput: () => Promise<Record<string, unknown>>) {
  const sql = storage.sql;
  const offer = terms(e, config.payTo);
  const item = resource(e, config.origin);
  const discovery = bazaar(e);
  function challenge(error: string, extra = {}) {
    const fields = { x402Version: 2, error, resource: item, accepts: [offer], extensions: { bazaar: discovery } };
    count(sql, e.path, "402_offered", offer.amount);
    return json(402, fields, { "payment-required": encode(fields), ...extra });
  }

  const header = request.headers.get("payment-signature");
  if (header === null) {
    if (selectFacilitator(config, sql) === "payai") checkBudget(sql, config.budget);
    return challenge("Payment required");
  }
  const payment = parsePayment(header, offer, item, discovery);
  if (!payment) return challenge("invalid_payload");
  const input = await readInput();
  if (!matches(e.input, input)) return json(400, { error: "invalid_input" });
  if (e.validateInput) e.validateInput(input);

  const outcome = await settleVerifiedPayment({
    payment, e, input, offer, item, config, storage, key, freeTier, methodTag: e.method
  });
  if (outcome.kind === "settled") {
    return json(200, outcome.product, { "payment-response": encode(outcome.receipt) });
  }
  if (outcome.kind === "conflict") return json(409, { error: outcome.error });
  if (outcome.kind === "unavailable") return json(503, { error: outcome.error });
  return challenge(
    outcome.error,
    outcome.failureReceipt ? { "payment-response": encode(outcome.failureReceipt) } : {}
  );
}
