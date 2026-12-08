import type { Endpoint } from "./index.ts";
import { BASE, address } from "../protocol.ts";
import { object, record } from "../schema.ts";
import { array, choice, integer, InvalidProductInput, string } from "./fields.ts";
import { auditDomainDns, validateDomainAuditInput } from "./domain-audit.ts";
import { checkWalletReadiness } from "./wallet-readiness.ts";

const version = "ql-seller-diligence-2026.12";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

// Hardcoded public Agent402 index endpoint ONLY — zero direct HTTP fetch to target domain (SSRF 0%).
const AGENT402_INDEX_BASE = "https://agent402.tools/api/index";

export function validateSellerDiligenceInput(input: Record<string, unknown>) {
  validateDomainAuditInput({ domain: input.domain });
  if (input.payTo !== undefined && input.payTo !== "") {
    if (typeof input.payTo !== "string" || !address.test(input.payTo)) {
      throw new InvalidProductInput("invalid_payto_address");
    }
  }
}

interface Agent402Summary {
  status: "indexed" | "not_listed" | "degraded";
  routable: boolean;
  health: number;
  toolCount: number;
  paidToolCount: number;
  networks: string[];
  paywallOk: boolean;
  paywallStatus: number;
  paywallMs: number;
  reputationVerdict: string;
  detail: string;
}

async function queryAgent402Index(domain: string, timeoutMs = 3500): Promise<Agent402Summary> {
  try {
    const url = `${AGENT402_INDEX_BASE}?seller=${encodeURIComponent(domain)}`;
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/json" }
    });
    if (res.status === 404) {
      await res.body?.cancel();
      return {
        status: "not_listed",
        routable: false,
        health: 0,
        toolCount: 0,
        paidToolCount: 0,
        networks: [],
        paywallOk: false,
        paywallStatus: 0,
        paywallMs: 0,
        reputationVerdict: "unlisted",
        detail: "Seller domain is not currently indexed on agent402.tools."
      };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return {
        status: "degraded",
        routable: false,
        health: 0,
        toolCount: 0,
        paidToolCount: 0,
        networks: [],
        paywallOk: false,
        paywallStatus: 0,
        paywallMs: 0,
        reputationVerdict: "unavailable",
        detail: `agent402_http_${res.status}`
      };
    }
    const body: unknown = await res.json();
    if (!record(body)) {
      return {
        status: "degraded",
        routable: false,
        health: 0,
        toolCount: 0,
        paidToolCount: 0,
        networks: [],
        paywallOk: false,
        paywallStatus: 0,
        paywallMs: 0,
        reputationVerdict: "unavailable",
        detail: "agent402_invalid_json"
      };
    }
    const rawHealth = typeof body.health === "number" && Number.isFinite(body.health)
      ? Math.max(0, Math.min(1, Math.round(body.health * 1000) / 1000))
      : 0;
    const toolCount = typeof body.toolCount === "number" && Number.isSafeInteger(body.toolCount) && body.toolCount >= 0
      ? Math.min(100_000, body.toolCount)
      : 0;
    const paidToolCount = typeof body.paidToolCount === "number" && Number.isSafeInteger(body.paidToolCount) && body.paidToolCount >= 0
      ? Math.min(100_000, body.paidToolCount)
      : 0;
    const networks = Array.isArray(body.networks)
      ? body.networks.filter((n): n is string => typeof n === "string" && n.length > 0).map(n => n.slice(0, 64)).slice(0, 16)
      : [];
    const paywall = record(body.paywall) ? body.paywall : undefined;
    const paywallOk = paywall?.ok === true;
    const paywallStatus = typeof paywall?.status === "number" && Number.isSafeInteger(paywall.status)
      ? Math.max(0, Math.min(999, paywall.status))
      : 0;
    const paywallMs = typeof paywall?.ms === "number" && Number.isFinite(paywall.ms) && paywall.ms >= 0
      ? Math.min(600_000, Math.round(paywall.ms))
      : 0;
    const rep = record(body.reputation) ? body.reputation : undefined;
    const reputationVerdict = typeof rep?.verdict === "string" && rep.verdict.length > 0
      ? rep.verdict.slice(0, 64)
      : "unknown";
    const errText = typeof body.error === "string" && body.error.length > 0 ? body.error.slice(0, 160) : "";

    return {
      status: "indexed",
      routable: body.routable === true,
      health: rawHealth,
      toolCount,
      paidToolCount,
      networks,
      paywallOk,
      paywallStatus,
      paywallMs,
      reputationVerdict,
      detail: errText || (body.routable === true ? "Indexed and routable on agent402.tools." : "Indexed on agent402.tools but not currently routable.")
    };
  } catch {
    return {
      status: "degraded",
      routable: false,
      health: 0,
      toolCount: 0,
      paidToolCount: 0,
      networks: [],
      paywallOk: false,
      paywallStatus: 0,
      paywallMs: 0,
      reputationVerdict: "unavailable",
      detail: "agent402_timeout_or_network_error"
    };
  }
}

export async function runSellerDiligence(input: Record<string, unknown>) {
  validateSellerDiligenceInput(input);
  const domain = String(input.domain).toLowerCase();
  const payTo = typeof input.payTo === "string" && input.payTo.length > 0 ? input.payTo.toLowerCase() : "";

  // Execute ONLY hardcoded trusted upstreams in parallel (DoH + optional Base RPC + agent402.tools index).
  const [dnsRes, walletRes, a402Res] = await Promise.all([
    auditDomainDns({ domain }),
    payTo ? checkWalletReadiness({ address: payTo, requiredUsdcMicro: "0" }) : Promise.resolve(null),
    queryAgent402Index(domain)
  ]);

  const warnings: string[] = [];
  const recommendations: string[] = [];
  let riskScore = 0;
  let forceHigh = false;

  // 1. Domain DNS & mail-auth risk signals
  const hasWebRecords = dnsRes.aRecords.length > 0 || dnsRes.aaaaRecords.length > 0;
  if (dnsRes.dnsStatus === "NXDOMAIN") {
    riskScore += 45;
    forceHigh = true;
    warnings.push("domain_nxdomain");
    recommendations.push("Do not pay an endpoint whose domain resolves to NXDOMAIN.");
  } else if (dnsRes.dnsStatus !== "NOERROR") {
    riskScore += 30;
    warnings.push("domain_dns_resolution_error");
    recommendations.push("Verify domain DNS health before trusting payment quotes.");
  } else if (!hasWebRecords) {
    riskScore += 15;
    warnings.push("domain_missing_a_or_aaaa_records");
    recommendations.push("Confirm whether the host resolves via A/AAAA before calling paid APIs.");
  }

  if (!dnsRes.spfPresent) {
    riskScore += 10;
    warnings.push("domain_spf_missing");
  } else if (dnsRes.spfAllPolicy === "pass_all") {
    riskScore += 15;
    warnings.push("domain_spf_permits_all");
  }
  if (!dnsRes.dmarcPresent) {
    riskScore += 10;
    warnings.push("domain_dmarc_missing");
  } else if (dnsRes.dmarcPolicy === "none") {
    riskScore += 5;
    warnings.push("domain_dmarc_monitor_only");
  }
  if (!dnsRes.dnssecValidated) {
    riskScore += 3;
  }

  // 2. Optional Base mainnet payTo wallet risk signals
  let walletReadiness: {
    checked: boolean;
    chain: string;
    address: string;
    blockNumber: number;
    accountType: "unchecked" | "eoa" | "eip7702_delegated" | "contract";
    nonce: number;
    ethBalance: string;
    usdcBalanceUsd: string;
    usdcBlacklisted: boolean;
    hasActivity: boolean;
    reasons: string[];
    rpcSource: string;
  };

  if (walletRes) {
    const isZero = payTo === ZERO_ADDR;
    const hasActivity = walletRes.nonce > 0 || walletRes.usdcBalanceMicro !== "0" || walletRes.ethBalanceWei !== "0";
    walletReadiness = {
      checked: true,
      chain: BASE,
      address: walletRes.address,
      blockNumber: walletRes.blockNumber,
      accountType: walletRes.accountType as "eoa" | "eip7702_delegated" | "contract",
      nonce: walletRes.nonce,
      ethBalance: walletRes.ethBalance,
      usdcBalanceUsd: walletRes.usdcBalanceUsd,
      usdcBlacklisted: walletRes.usdcBlacklisted,
      hasActivity,
      reasons: walletRes.reasons,
      rpcSource: walletRes.rpcSource
    };
    if (isZero) {
      riskScore += 50;
      forceHigh = true;
      warnings.push("payto_zero_address");
      recommendations.push("Abort payment: payTo is the burn zero address.");
    }
    if (walletRes.usdcBlacklisted) {
      riskScore += 50;
      forceHigh = true;
      warnings.push("payto_usdc_blacklisted");
      recommendations.push("Abort payment: payTo address is blacklisted on Circle Base USDC.");
    }
    if (walletRes.accountType === "contract") {
      riskScore += 12;
      warnings.push("payto_smart_contract_wallet");
      recommendations.push("Confirm seller contract wallet supports receiving Base USDC safely.");
    }
    if (!hasActivity) {
      riskScore += 15;
      warnings.push("payto_unfunded_zero_activity_wallet");
      recommendations.push("Use a low budget cap first; payTo has zero on-chain ETH, USDC, and nonce activity.");
    } else if (walletRes.nonce === 0) {
      riskScore += 5;
      warnings.push("payto_zero_outbound_nonce");
    }
  } else {
    riskScore += 8;
    warnings.push("payto_not_provided_onchain_skipped");
    recommendations.push("Pass payTo=0x... from the seller's 402 quote to verify on-chain USDC blacklist and wallet activity.");
    walletReadiness = {
      checked: false,
      chain: BASE,
      address: "",
      blockNumber: 0,
      accountType: "unchecked",
      nonce: 0,
      ethBalance: "",
      usdcBalanceUsd: "",
      usdcBlacklisted: false,
      hasActivity: false,
      reasons: ["payto_not_provided"],
      rpcSource: ""
    };
  }

  // 3. Agent402 router index signals
  if (a402Res.status === "indexed") {
    if (!a402Res.routable) {
      riskScore += 15;
      warnings.push("agent402_seller_not_routable");
      recommendations.push("Seller is indexed on agent402.tools but not currently marked routable.");
    }
    if (!a402Res.paywallOk) {
      riskScore += 20;
      warnings.push("agent402_paywall_check_failed");
      recommendations.push("Verify the seller's live 402 quote with /v1/x402/challenge-audit before signing.");
    }
    if (a402Res.health < 0.8) {
      riskScore += 15;
      warnings.push("agent402_low_health_score");
    }
    if (a402Res.networks.length > 0 && !a402Res.networks.includes(BASE)) {
      riskScore += 10;
      warnings.push("agent402_missing_base_mainnet");
    }
    if (a402Res.toolCount === 0) {
      riskScore += 10;
      warnings.push("agent402_zero_indexed_tools");
    }
    if (a402Res.routable && a402Res.paywallOk && a402Res.health >= 0.9 && a402Res.paidToolCount > 0) {
      riskScore = Math.max(0, riskScore - 5);
    }
  } else if (a402Res.status === "not_listed") {
    riskScore += 12;
    warnings.push("agent402_seller_not_listed");
    recommendations.push("Seller is not indexed on agent402.tools; inspect its 402 quote before sending USDC.");
  } else {
    riskScore += 8;
    warnings.push("agent402_lookup_degraded");
    recommendations.push("agent402.tools telemetry was temporarily unavailable; rely on DNS and on-chain checks or retry later.");
  }

  if (forceHigh) {
    riskScore = Math.max(70, riskScore);
  }
  riskScore = Math.max(0, Math.min(100, Math.round(riskScore)));
  const riskGrade: "LOW" | "MODERATE" | "HIGH" =
    riskScore <= 30 ? "LOW" : riskScore <= 65 ? "MODERATE" : "HIGH";

  if (recommendations.length === 0) {
    recommendations.push("Proceed with standard per-call maxBudgetMicro cap and verify PAYMENT-REQUIRED terms before signing.");
  }

  const upstreamsUsed = [
    `doh:${dnsRes.resolver}`,
    ...(walletRes ? [`rpc:${walletRes.rpcSource}`] : []),
    `agent402:${a402Res.status}`
  ];

  const summary = `Due diligence for ${domain}: risk ${riskGrade} (${riskScore}/100). DNS=${dnsRes.dnsStatus} (mailScore=${dnsRes.mailSecurityScore}), wallet=${walletReadiness.checked ? `${walletReadiness.accountType}/blacklisted=${walletReadiness.usdcBlacklisted}` : "unchecked"}, agent402=${a402Res.status}${a402Res.status === "indexed" ? `(routable=${a402Res.routable},health=${a402Res.health})` : ""}.`.slice(0, 320);

  return {
    domain,
    payTo,
    riskScore,
    riskGrade,
    summary,
    domainTrust: {
      dnsStatus: dnsRes.dnsStatus,
      dnssecValidated: dnsRes.dnssecValidated,
      hasWebRecords,
      canReceiveMail: dnsRes.canReceiveMail,
      mxCount: dnsRes.mxRecords.length,
      spfPresent: dnsRes.spfPresent,
      spfAllPolicy: dnsRes.spfAllPolicy,
      dmarcPresent: dnsRes.dmarcPresent,
      dmarcPolicy: dnsRes.dmarcPolicy,
      dkimFoundSelectors: dnsRes.dkimFoundSelectors,
      mailSecurityScore: dnsRes.mailSecurityScore,
      spoofingRisk: dnsRes.spoofingRisk,
      resolver: dnsRes.resolver
    },
    walletReadiness,
    agent402: a402Res,
    warnings: warnings.slice(0, 24),
    recommendations: recommendations.slice(0, 10),
    upstreamsUsed: upstreamsUsed.slice(0, 6)
  };
}

const exampleInput = {
  domain: "quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev",
  payTo: "0xb1b48f550a7E1Fbf618379f4C8eC4642bF953586"
};

const exampleOutput = {
  domain: "quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev",
  payTo: "0xb1b48f550a7e1fbf618379f4c8ec4642bf953586",
  riskScore: 15,
  riskGrade: "LOW",
  summary: "Due diligence for quiet-ledger-x402.quiet-ledger-27a12e8884b5.workers.dev: risk LOW (15/100). DNS=NOERROR (mailScore=100), wallet=eoa/blacklisted=false, agent402=indexed(routable=true,health=1).",
  domainTrust: {
    dnsStatus: "NOERROR",
    dnssecValidated: true,
    hasWebRecords: true,
    canReceiveMail: true,
    mxCount: 1,
    spfPresent: true,
    spfAllPolicy: "hardfail",
    dmarcPresent: true,
    dmarcPolicy: "reject",
    dkimFoundSelectors: ["google"],
    mailSecurityScore: 100,
    spoofingRisk: "low",
    resolver: "cloudflare-doh"
  },
  walletReadiness: {
    checked: true,
    chain: BASE,
    address: "0xb1b48f550a7e1fbf618379f4c8ec4642bf953586",
    blockNumber: 39000000,
    accountType: "eoa",
    nonce: 3,
    ethBalance: "0.001000000000000000",
    usdcBalanceUsd: "1.000000",
    usdcBlacklisted: false,
    hasActivity: true,
    reasons: ["ready_for_base_usdc_x402"],
    rpcSource: "mainnet.base.org"
  },
  agent402: {
    status: "indexed",
    routable: true,
    health: 1,
    toolCount: 8,
    paidToolCount: 8,
    networks: [BASE],
    paywallOk: true,
    paywallStatus: 402,
    paywallMs: 120,
    reputationVerdict: "not-enough-data",
    detail: "Indexed and routable on agent402.tools."
  },
  warnings: [],
  recommendations: [
    "Proceed with standard per-call maxBudgetMicro cap and verify PAYMENT-REQUIRED terms before signing."
  ],
  upstreamsUsed: ["doh:cloudflare-doh", "rpc:mainnet.base.org", "agent402:indexed"]
};

export const sellerDiligence: Endpoint = {
  path: "/v1/intel/x402-seller-diligence",
  method: "GET",
  name: "x402 seller due diligence report",
  priceMicro: "50000",
  description: "Use when an agent is evaluating an unfamiliar x402 API seller before sending Base USDC and needs a single one-stop due diligence report combining live DNS/MX/SPF/DMARC/DKIM verification, optional live Base mainnet payTo wallet readiness & Circle USDC blacklist check, and Agent402 router health telemetry with 0% SSRF (zero direct requests to target domain).",
  source: "composite:doh+base-rpc+agent402/seller-diligence",
  version,
  tags: ["x402", "due-diligence", "seller-audit", "base-usdc", "dns"],
  examples: [
    "Run one-stop pre-payment due diligence on an unfamiliar x402 seller domain and Base payTo wallet before sending USDC.",
    "Check seller DNS trust, Circle USDC blacklist status, wallet activity, and Agent402 router health in a single $0.05 call."
  ],
  inputSummary: "GET ?domain=seller.example.com (required, strict public FQDN) &payTo=0x40hex (optional)",
  outputSummary: '{"data":{"domain":"string","payTo":"string","riskScore":"0..100","riskGrade":"LOW|MODERATE|HIGH","summary":"string","domainTrust":{...},"walletReadiness":{...},"agent402":{...},"warnings":"string[]","recommendations":"string[]","upstreamsUsed":"string[]"},"provenance":{...}}',
  input: object({
    domain: {
      type: "string",
      minLength: 3,
      maxLength: 253,
      pattern: "^(?=.{3,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z]{2,63}$"
    },
    payTo: {
      type: "string",
      minLength: 0,
      maxLength: 42,
      pattern: "^(?:0x[0-9a-fA-F]{40})?$"
    }
  }, ["domain"]),
  output: object({
    domain: string(253),
    payTo: string(42),
    riskScore: integer(100),
    riskGrade: choice("LOW", "MODERATE", "HIGH"),
    summary: string(320),
    domainTrust: object({
      dnsStatus: choice("NOERROR", "NXDOMAIN", "SERVFAIL", "OTHER"),
      dnssecValidated: { type: "boolean" },
      hasWebRecords: { type: "boolean" },
      canReceiveMail: { type: "boolean" },
      mxCount: integer(16),
      spfPresent: { type: "boolean" },
      spfAllPolicy: choice("hardfail", "softfail", "neutral", "pass_all", "missing"),
      dmarcPresent: { type: "boolean" },
      dmarcPolicy: choice("reject", "quarantine", "none", "missing"),
      dkimFoundSelectors: array(string(63), 8),
      mailSecurityScore: integer(100),
      spoofingRisk: choice("low", "medium", "high", "critical"),
      resolver: string(64)
    }),
    walletReadiness: object({
      checked: { type: "boolean" },
      chain: string(32),
      address: string(42),
      blockNumber: integer(9007199254740991),
      accountType: choice("unchecked", "eoa", "eip7702_delegated", "contract"),
      nonce: integer(9007199254740991),
      ethBalance: string(40),
      usdcBalanceUsd: string(32),
      usdcBlacklisted: { type: "boolean" },
      hasActivity: { type: "boolean" },
      reasons: array(string(120), 8),
      rpcSource: string(64)
    }),
    agent402: object({
      status: choice("indexed", "not_listed", "degraded"),
      routable: { type: "boolean" },
      health: { type: "number", minimum: 0, maximum: 1 },
      toolCount: integer(100_000),
      paidToolCount: integer(100_000),
      networks: array(string(64), 16),
      paywallOk: { type: "boolean" },
      paywallStatus: integer(999),
      paywallMs: integer(600_000),
      reputationVerdict: string(64),
      detail: string(160)
    }),
    warnings: array(string(120), 24),
    recommendations: array(string(180), 10),
    upstreamsUsed: array(string(64), 6)
  }),
  exampleInput,
  exampleOutput,
  exampleSha256: "6857bf8a8507cdd2a9a466b94f6c261f353917ece18837dad6b591826ff03b5a",
  validateInput: validateSellerDiligenceInput,
  run: runSellerDiligence
};
