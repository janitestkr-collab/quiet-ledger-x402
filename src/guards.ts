import { address, BASE } from "./protocol.ts";
import { record } from "./schema.ts";

export interface Env {
  LEDGER: DurableObjectNamespace;
  SALES_MODE: string;
  PUBLIC_ORIGIN: string;
  PAY_TO: string;
  DAILY_REQUEST_LIMIT: string;
  FREE_CREDIT_BUDGET: string;
  FREE_DAILY_LIMIT?: string;
  MCP_REGISTRY_AUTH?: string;
  FACILITATOR_MODE?: string;
  CDP_API_KEY_ID?: string;
  CDP_API_KEY_SECRET?: string;
  CDP_MONTHLY_FREE_CAP?: string;
}

export type FacilitatorMode = "payai" | "cdp" | "auto";
export const CDP_MONTHLY_FREE_HARD_CAP = 950;

export class Closed extends Error {}
export class RateLimited extends Error {}
export class CdpMonthlyCapReached extends Error {}

function limit(text: string, max: number) {
  if (typeof text !== "string" || !/^[1-9]\d*$/.test(text)) throw new Closed("configuration_closed");
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n > max) throw new Closed("configuration_closed");
  return n;
}

export function facilitatorConfig(env: Env) {
  const rawMode = (env.FACILITATOR_MODE ?? "").trim().toLowerCase() || "payai";
  if (rawMode !== "payai" && rawMode !== "cdp" && rawMode !== "auto") {
    throw new Closed("configuration_closed");
  }
  const cdpMonthlyCap = env.CDP_MONTHLY_FREE_CAP !== undefined && env.CDP_MONTHLY_FREE_CAP !== ""
    ? limit(env.CDP_MONTHLY_FREE_CAP, CDP_MONTHLY_FREE_HARD_CAP)
    : CDP_MONTHLY_FREE_HARD_CAP;
  const cdpKeyId = (env.CDP_API_KEY_ID ?? "").trim();
  const cdpKeySecret = (env.CDP_API_KEY_SECRET ?? "").trim();
  const cdpConfigured = Boolean(cdpKeyId && cdpKeySecret);
  return {
    mode: rawMode as FacilitatorMode,
    cdpConfigured,
    cdpKeyId,
    cdpKeySecret,
    cdpMonthlyCap
  };
}

export function salesConfig(env: Env) {
  if (env.SALES_MODE !== "free-only" || !address.test(env.PAY_TO) || /^0x0{40}$/i.test(env.PAY_TO)) {
    throw new Closed("sales_closed");
  }
  const u = new URL(env.PUBLIC_ORIGIN);
  if (u.protocol !== "https:" || u.origin !== env.PUBLIC_ORIGIN) throw new Closed("invalid_origin");
  return {
    origin: u.origin,
    payTo: env.PAY_TO,
    budget: limit(env.FREE_CREDIT_BUDGET, 980),
    facilitator: facilitatorConfig(env)
  };
}

export function dailyCaps(env: Env) {
  const total = limit(env.DAILY_REQUEST_LIMIT, 4000);
  const freeCap = env.FREE_DAILY_LIMIT !== undefined && env.FREE_DAILY_LIMIT !== ""
    ? limit(env.FREE_DAILY_LIMIT, Math.min(1500, total))
    : total >= 2
      ? Math.max(1, Math.min(1500, Math.floor(total * 0.375)))
      : 0;
  const paidCap = Math.max(1, total - freeCap);
  if (freeCap + paidCap > 4000) throw new Closed("configuration_closed");
  return { total, freeCap, paidCap };
}

// Reserve 3.00 credits per attempt in centicredits (covers live Base EIP-3009 rate ~2.16 + gas spike buffer), even for a lost settlement reply.
export const RESERVE_CENTI = 300;
export const SOFT_ATTEMPTS = 240;
export const HARD_ATTEMPTS = 320;
export function usage(sql: SqlStorage) {
  const attempts = Number(sql.exec("SELECT reserved FROM quota WHERE id=1").one().reserved) / RESERVE_CENTI;
  return { attempts, alert: attempts >= HARD_ATTEMPTS ? "stopped" : attempts >= SOFT_ATTEMPTS ? "near_limit" : "ok" };
}

export function initBudget(sql: SqlStorage) {
  sql.exec("CREATE TABLE IF NOT EXISTS quota (id INTEGER PRIMARY KEY CHECK(id=1), day TEXT NOT NULL, admitted INTEGER NOT NULL, reserved INTEGER NOT NULL, free_admitted INTEGER NOT NULL DEFAULT 0)");
  const cols = sql.exec<{ name: string }>("PRAGMA table_info(quota)").toArray().map(c => c.name);
  if (!cols.includes("free_admitted")) {
    sql.exec("ALTER TABLE quota ADD COLUMN free_admitted INTEGER NOT NULL DEFAULT 0");
  }
  sql.exec("INSERT OR IGNORE INTO quota (id, day, admitted, reserved, free_admitted) VALUES (1,'',0,0,0)");
  sql.exec("CREATE TABLE IF NOT EXISTS purchases (nonce_key TEXT PRIMARY KEY, request_key TEXT NOT NULL, tx TEXT, sealed BLOB) WITHOUT ROWID");
  sql.exec("CREATE TABLE IF NOT EXISTS cdp_monthly_quota (month TEXT PRIMARY KEY, attempts INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID");
}

export function cdpMonthKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 7);
}

export function cdpMonthlyUsage(sql: SqlStorage, now = Date.now()) {
  const month = cdpMonthKey(now);
  const row = sql.exec<{ attempts: number }>("SELECT attempts FROM cdp_monthly_quota WHERE month=?", month).toArray()[0];
  return { month, attempts: Number(row?.attempts ?? 0) };
}

export function reserveCdp(
  storage: DurableObjectStorage,
  cap: number,
  nonceKey: string,
  requestKey: string,
  now = Date.now()
) {
  const boundedCap = Math.min(CDP_MONTHLY_FREE_HARD_CAP, cap);
  const month = cdpMonthKey(now);
  storage.transactionSync(() => {
    const current = cdpMonthlyUsage(storage.sql, now).attempts;
    if (current >= boundedCap) throw new CdpMonthlyCapReached("cdp_monthly_free_cap");
    if (purchase(storage.sql, nonceKey)) throw new Closed("payment_already_reserved");
    storage.sql.exec("INSERT INTO purchases(nonce_key,request_key) VALUES (?,?)", nonceKey, requestKey);
    storage.sql.exec(
      "INSERT INTO cdp_monthly_quota(month,attempts) VALUES (?,1) ON CONFLICT(month) DO UPDATE SET attempts=attempts+1",
      month
    );
  });
}

export function admit(sql: SqlStorage, env: Env, bucket: "paid" | "free" = "paid", now = Date.now()) {
  const { freeCap, paidCap } = dailyCaps(env);
  const day = new Date(now).toISOString().slice(0, 10);
  if (bucket === "free") {
    if (freeCap <= 0) throw new RateLimited("free_daily_quota_reached");
    const r = sql.exec(
      "UPDATE quota SET free_admitted=CASE WHEN day=? THEN free_admitted+1 ELSE 1 END, admitted=CASE WHEN day=? THEN admitted ELSE 0 END, day=? WHERE id=1 AND (day<>? OR free_admitted<?) RETURNING free_admitted",
      day, day, day, day, freeCap
    );
    if (!r.toArray().length) throw new RateLimited("free_daily_quota_reached");
    return;
  }
  const r = sql.exec(
    "UPDATE quota SET admitted=CASE WHEN day=? THEN admitted+1 ELSE 1 END, free_admitted=CASE WHEN day=? THEN free_admitted ELSE 0 END, day=? WHERE id=1 AND (day<>? OR admitted<?) RETURNING admitted",
    day, day, day, day, paidCap
  );
  if (!r.toArray().length) throw new Closed("daily_quota_reached");
}

export function checkBudget(sql: SqlStorage, budget: number) {
  const attempts = usage(sql).attempts;
  if (attempts >= HARD_ATTEMPTS) throw new Closed("settlement_attempt_cap");
  if ((attempts + 1) * RESERVE_CENTI > budget * 100) {
    throw new Closed("free_credit_cap");
  }
}

export function reserve(storage: DurableObjectStorage, budget: number, nonceKey: string, requestKey: string) {
  storage.transactionSync(() => {
    checkBudget(storage.sql, budget);
    if (purchase(storage.sql, nonceKey)) throw new Closed("payment_already_reserved");
    storage.sql.exec("INSERT INTO purchases(nonce_key,request_key) VALUES (?,?)", nonceKey, requestKey);
    storage.sql.exec("UPDATE quota SET reserved=reserved+? WHERE id=1", RESERVE_CENTI);
  });
}

export function purchase(sql: SqlStorage, key: string) {
  return sql.exec<{ request_key: string; tx: string | null; sealed: ArrayBuffer | null }>(
    "SELECT request_key,tx,sealed FROM purchases WHERE nonce_key=?", key).toArray()[0];
}

export function checkFreeTier(credit: unknown, pricing: unknown, payTo: string, now: number) {
  if (!record(credit) || !["available", "low"].includes(String(credit.status)) || credit.exhausted !== false ||
      credit.addressType !== "evm" || credit.network !== BASE ||
      typeof credit.payTo !== "string" || credit.payTo.toLowerCase() !== payTo.toLowerCase()) {
    throw new Closed("free_credit_unconfirmed");
  }
  if (!record(pricing) || !Array.isArray(pricing.rates) || !Array.isArray(pricing.upcoming)) {
    throw new Closed("pricing_unknown");
  }
  const age = now - Date.parse(String(pricing.asOf));
  if (!Number.isFinite(age) || age < -30_000 || age > 120_000) throw new Closed("pricing_stale");
  const baseRate = (r: unknown) => record(r) && r.network === BASE && r.scheme === "exact" && r.transferMethod === "eip3009";
  const rates = pricing.rates.filter(baseRate);
  if (rates.length !== 1) throw new Closed("pricing_unknown");
  for (const r of [...rates, ...pricing.upcoming.filter(baseRate)]) {
    if (r.published !== true || typeof r.credits !== "string" || !/^\d+(\.\d{1,6})?$/.test(r.credits) ||
        Number(r.credits) > RESERVE_CENTI / 100) throw new Closed("pricing_above_reserve");
  }
}
