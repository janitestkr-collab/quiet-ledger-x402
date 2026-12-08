import type { Endpoint } from "./index.ts";
import { object, record } from "../schema.ts";
import { array, choice, integer, InvalidProductInput, string } from "./fields.ts";

const version = "ql-dns-audit-2026.12";

// Hardcoded public DNS-over-HTTPS resolvers only — zero direct fetch to target domain (SSRF 0%).
const DOH_RESOLVERS = [
  { label: "cloudflare-doh", baseUrl: "https://cloudflare-dns.com/dns-query", accept: "application/dns-json" },
  { label: "google-doh", baseUrl: "https://dns.google/resolve", accept: "application/json" }
] as const;

const DISALLOWED_SUFFIXES = [
  "localhost",
  "local",
  "internal",
  "arpa",
  "lan",
  "localdomain",
  "home",
  "corp",
  "intranet",
  "private"
];

const DEFAULT_DKIM_SELECTORS = ["google", "selector1", "selector2", "default"];

const FQDN_RE = /^(?=.{3,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;
const DKIM_SELECTOR_RE = /^[a-zA-Z0-9_-]{0,63}$/;

export function validateDomainAuditInput(input: Record<string, unknown>) {
  const domainRaw = typeof input.domain === "string" ? input.domain : "";
  const domain = domainRaw.toLowerCase();
  if (!FQDN_RE.test(domain)) {
    throw new InvalidProductInput("invalid_public_fqdn");
  }
  for (const suffix of DISALLOWED_SUFFIXES) {
    if (domain === suffix || domain.endsWith("." + suffix)) {
      throw new InvalidProductInput("reserved_or_internal_domain");
    }
  }
  if (input.dkimSelector !== undefined) {
    const sel = String(input.dkimSelector);
    if (!DKIM_SELECTOR_RE.test(sel)) {
      throw new InvalidProductInput("invalid_dkim_selector");
    }
  }
}

interface DohAnswer {
  type: number;
  data: string;
}

interface DohResult {
  status: number;
  ad: boolean;
  answers: DohAnswer[];
  resolver: string;
}

async function queryDoh(name: string, type: string, timeoutMs = 3500): Promise<DohResult> {
  let lastErr: unknown;
  for (const r of DOH_RESOLVERS) {
    try {
      const url = `${r.baseUrl}?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`;
      const res = await fetch(url, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: r.accept }
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`doh_http_${res.status}`);
      }
      const body: unknown = await res.json();
      if (!record(body) || typeof body.Status !== "number") throw new Error("doh_invalid_json");
      const rawAnswers = Array.isArray(body.Answer) ? body.Answer : [];
      const answers: DohAnswer[] = [];
      for (const a of rawAnswers) {
        if (record(a) && typeof a.type === "number" && typeof a.data === "string") {
          answers.push({ type: a.type, data: a.data });
        }
      }
      return { status: body.Status, ad: body.AD === true, answers, resolver: r.label };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("doh_unavailable");
}

function unquoteTxt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"')) return trimmed;
  const parts: string[] = [];
  for (const m of trimmed.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
    parts.push(m[1].replace(/\\(.)/g, "$1"));
  }
  return parts.length ? parts.join("") : trimmed.replace(/^"|"$/g, "");
}

function stripTrailingDot(host: string): string {
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

function mapDnsStatus(rcode: number): "NOERROR" | "NXDOMAIN" | "SERVFAIL" | "OTHER" {
  if (rcode === 0) return "NOERROR";
  if (rcode === 3) return "NXDOMAIN";
  if (rcode === 2) return "SERVFAIL";
  return "OTHER";
}

function parseSpf(txtValues: string[]) {
  const spfRecords = txtValues.filter(t => /^v=spf1(?:\s|$)/i.test(t));
  if (!spfRecords.length) {
    return { present: false, multiple: false, record: "", allPolicy: "missing" as const, estimatedLookups: 0 };
  }
  const spf = spfRecords[0].slice(0, 512);
  const tokens = spf.split(/\s+/).slice(1);
  let lookups = 0;
  let allPolicy: "hardfail" | "softfail" | "neutral" | "pass_all" | "missing" = "missing";
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (/^[+-~?]?(?:include:|a(?:[:/]|$)|mx(?:[:/]|$)|ptr(?:[:/]|$)|exists:)/i.test(lower) || lower.startsWith("redirect=")) {
      lookups++;
    }
    if (lower === "-all") allPolicy = "hardfail";
    else if (lower === "~all") allPolicy = "softfail";
    else if (lower === "?all") allPolicy = "neutral";
    else if (lower === "+all" || lower === "all") allPolicy = "pass_all";
  }
  return {
    present: true,
    multiple: spfRecords.length > 1,
    record: spf,
    allPolicy,
    estimatedLookups: Math.min(64, lookups)
  };
}

function parseDmarc(txtValues: string[]) {
  const dmarc = txtValues.find(t => /^v=DMARC1(?:\s*;|$)/i.test(t));
  if (!dmarc) {
    return { present: false, record: "", policy: "missing" as const, subdomainPolicy: "", pct: -1 };
  }
  const tags = new Map<string, string>();
  for (const part of dmarc.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      tags.set(part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim().toLowerCase());
    }
  }
  const p = tags.get("p");
  const policy: "reject" | "quarantine" | "none" | "missing" =
    p === "reject" || p === "quarantine" || p === "none" ? p : "missing";
  const spRaw = tags.get("sp") ?? "";
  const subdomainPolicy = spRaw === "reject" || spRaw === "quarantine" || spRaw === "none" ? spRaw : "";
  const pctRaw = tags.get("pct");
  const pctNum = pctRaw !== undefined && /^\d{1,3}$/.test(pctRaw) ? Math.min(100, Number(pctRaw)) : 100;
  return { present: true, record: dmarc.slice(0, 512), policy, subdomainPolicy, pct: pctNum };
}

export async function auditDomainDns(input: Record<string, unknown>) {
  validateDomainAuditInput(input);
  const domain = String(input.domain).toLowerCase();
  const customSelector = typeof input.dkimSelector === "string" && input.dkimSelector.length > 0 ? input.dkimSelector : "";
  const selectorsToCheck = customSelector ? [customSelector] : DEFAULT_DKIM_SELECTORS;

  const [aRes, aaaaRes, mxRes, nsRes, txtRes, caaRes, dmarcRes, ...dkimResList] = await Promise.all([
    queryDoh(domain, "A"),
    queryDoh(domain, "AAAA"),
    queryDoh(domain, "MX"),
    queryDoh(domain, "NS"),
    queryDoh(domain, "TXT"),
    queryDoh(domain, "CAA"),
    queryDoh(`_dmarc.${domain}`, "TXT"),
    ...selectorsToCheck.map(sel => queryDoh(`${sel}._domainkey.${domain}`, "TXT"))
  ]);

  const dnsStatus = mapDnsStatus(aRes.status);
  const dnssecValidated = Boolean(aRes.ad || mxRes.ad || txtRes.ad);
  const resolver = aRes.resolver;

  const aRecords = aRes.answers.filter(a => a.type === 1).map(a => a.data.slice(0, 64)).slice(0, 16);
  const aaaaRecords = aaaaRes.answers.filter(a => a.type === 28).map(a => a.data.slice(0, 64)).slice(0, 16);
  const nsRecords = nsRes.answers.filter(a => a.type === 2).map(a => stripTrailingDot(a.data).slice(0, 253)).slice(0, 16);
  const caaRecords = caaRes.answers.filter(a => a.type === 257).map(a => a.data.slice(0, 256)).slice(0, 16);

  const mxRecords: { priority: number; exchange: string }[] = [];
  for (const a of mxRes.answers) {
    if (a.type !== 15) continue;
    const m = /^(\d{1,5})\s+(\S+)$/.exec(a.data.trim());
    if (m) {
      const priority = Math.min(65535, Number(m[1]));
      const exchange = stripTrailingDot(m[2]).toLowerCase().slice(0, 253);
      mxRecords.push({ priority, exchange });
    }
  }
  mxRecords.sort((x, y) => x.priority - y.priority || x.exchange.localeCompare(y.exchange));
  const boundedMx = mxRecords.slice(0, 16);

  const rootTxt = txtRes.answers.filter(a => a.type === 16).map(a => unquoteTxt(a.data));
  const spf = parseSpf(rootTxt);
  const dmarcTxt = dmarcRes.answers.filter(a => a.type === 16).map(a => unquoteTxt(a.data));
  const dmarc = parseDmarc(dmarcTxt);

  const dkimFoundSelectors: string[] = [];
  for (let i = 0; i < selectorsToCheck.length; i++) {
    const txts = dkimResList[i].answers.filter(a => a.type === 16).map(a => unquoteTxt(a.data));
    if (txts.some(t => /(?:^|;\s*)v=DKIM1\b/i.test(t) || /(?:^|;\s*)p=[A-Za-z0-9+/=]{16,}/i.test(t))) {
      dkimFoundSelectors.push(selectorsToCheck[i]);
    }
  }

  const canReceiveMail = boundedMx.length > 0 && !(boundedMx.length === 1 && boundedMx[0].exchange === "");

  const issues: string[] = [];
  const recommendations: string[] = [];
  let score = 0;

  if (dnsStatus === "NXDOMAIN") {
    issues.push("domain_nxdomain");
  }
  if (spf.present) {
    score += 20;
    if (spf.allPolicy === "hardfail") score += 15;
    else if (spf.allPolicy === "softfail") score += 10;
    else if (spf.allPolicy === "pass_all") {
      issues.push("spf_permits_all_senders");
      recommendations.push("Replace +all in SPF with ~all or -all.");
    } else {
      issues.push("spf_weak_all_qualifier");
      recommendations.push("End SPF policy with -all or ~all.");
    }
    if (spf.multiple) {
      issues.push("multiple_spf_records_rfc7208_permerror");
      recommendations.push("Consolidate multiple v=spf1 TXT records into one.");
      score = Math.max(0, score - 15);
    }
    if (spf.estimatedLookups > 10) {
      issues.push("spf_lookup_limit_exceeded");
      recommendations.push("Reduce SPF DNS lookup mechanisms to 10 or fewer.");
      score = Math.max(0, score - 10);
    }
  } else {
    issues.push("spf_missing");
    recommendations.push("Publish a v=spf1 TXT record restricting authorized mail senders.");
  }

  if (dmarc.present) {
    score += 20;
    if (dmarc.policy === "reject") score += 25;
    else if (dmarc.policy === "quarantine") score += 15;
    else {
      issues.push("dmarc_policy_monitor_only_none");
      recommendations.push("Advance DMARC policy from p=none to p=quarantine or p=reject.");
    }
    if (dmarc.pct >= 0 && dmarc.pct < 100) {
      issues.push("dmarc_partial_enforcement_pct");
      recommendations.push("Increase DMARC pct tag to 100 once monitoring passes.");
    }
  } else {
    issues.push("dmarc_missing");
    recommendations.push("Publish a _dmarc TXT record with v=DMARC1 and p=quarantine or p=reject.");
  }

  if (dkimFoundSelectors.length > 0) {
    score += 15;
  } else {
    issues.push(customSelector ? "requested_dkim_selector_not_found" : "no_common_dkim_selector_found");
    recommendations.push("Verify DKIM TXT publication or pass an explicit dkimSelector.");
  }

  if (dnssecValidated) score += 5;
  score = Math.max(0, Math.min(100, score));

  const spoofingRisk: "low" | "medium" | "high" | "critical" =
    dnsStatus === "NXDOMAIN"
      ? "high"
      : dmarc.policy === "reject" && (spf.allPolicy === "hardfail" || spf.allPolicy === "softfail") && !spf.multiple
        ? "low"
        : dmarc.present && spf.present && spf.allPolicy !== "pass_all"
          ? "medium"
          : spf.allPolicy === "pass_all" || (!spf.present && !dmarc.present)
            ? "critical"
            : "high";

  return {
    domain,
    dnsStatus,
    dnssecValidated,
    aRecords,
    aaaaRecords,
    mxRecords: boundedMx,
    nsRecords,
    caaRecords,
    canReceiveMail,
    spfPresent: spf.present,
    spfRecord: spf.record,
    spfAllPolicy: spf.allPolicy,
    spfEstimatedLookups: spf.estimatedLookups,
    dmarcPresent: dmarc.present,
    dmarcPolicy: dmarc.policy,
    dmarcSubdomainPolicy: dmarc.subdomainPolicy,
    dmarcPct: dmarc.pct,
    dmarcRecord: dmarc.record,
    dkimCheckedSelectors: selectorsToCheck.slice(0, 8),
    dkimFoundSelectors: dkimFoundSelectors.slice(0, 8),
    spoofingRisk,
    mailSecurityScore: score,
    issues: issues.slice(0, 16),
    recommendations: recommendations.slice(0, 8),
    resolver
  };
}

const exampleInput = {
  domain: "example.com"
};

const exampleOutput = {
  domain: "example.com",
  dnsStatus: "NOERROR",
  dnssecValidated: true,
  aRecords: ["93.184.215.14"],
  aaaaRecords: ["2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  mxRecords: [],
  nsRecords: ["a.iana-servers.net", "b.iana-servers.net"],
  caaRecords: [],
  canReceiveMail: false,
  spfPresent: true,
  spfRecord: "v=spf1 -all",
  spfAllPolicy: "hardfail",
  spfEstimatedLookups: 0,
  dmarcPresent: false,
  dmarcPolicy: "missing",
  dmarcSubdomainPolicy: "",
  dmarcPct: -1,
  dmarcRecord: "",
  dkimCheckedSelectors: ["google", "selector1", "selector2", "default"],
  dkimFoundSelectors: [],
  spoofingRisk: "high",
  mailSecurityScore: 40,
  issues: ["dmarc_missing", "no_common_dkim_selector_found"],
  recommendations: [
    "Publish a _dmarc TXT record with v=DMARC1 and p=quarantine or p=reject.",
    "Verify DKIM TXT publication or pass an explicit dkimSelector."
  ],
  resolver: "cloudflare-doh"
};

export const domainAudit: Endpoint = {
  path: "/v1/dns/domain-audit",
  method: "GET",
  name: "Live DNS, SPF & DMARC domain audit",
  priceMicro: "5000",
  description: "Use when an agent is verifying a public domain or recipient email domain before sending mail, onboarding a counterparty, or citing an external organization, and needs live DNS-over-HTTPS A/AAAA/MX/NS/CAA records, DNSSEC flag, parsed SPF lookup count and all policy, DMARC policy/sp/pct, DKIM selector presence, and mail-spoofing risk diagnostics.",
  source: "doh:cloudflare-google/dns-audit",
  version,
  tags: ["x402", "dns", "spf", "dmarc", "email-security"],
  examples: [
    "Audit a counterparty domain's live MX, SPF, DMARC, and DKIM DNS records before trusting or sending email.",
    "Check whether a domain has SPF >10 lookups, +all misconfiguration, or missing DMARC reject/quarantine policy."
  ],
  inputSummary: "GET ?domain=example.com (required, public FQDN) &dkimSelector=google (optional)",
  outputSummary: '{"data":{"domain":"string","dnsStatus":"NOERROR|NXDOMAIN|SERVFAIL|OTHER","mxRecords":"array","spfPresent":"bool","spfAllPolicy":"string","dmarcPresent":"bool","dmarcPolicy":"string","dkimFoundSelectors":"string[]","spoofingRisk":"low|medium|high|critical","mailSecurityScore":"0..100","issues":"string[]","resolver":"string"},"provenance":{...}}',
  input: object({
    domain: {
      type: "string",
      minLength: 3,
      maxLength: 253,
      pattern: "^(?=.{3,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)+[a-zA-Z]{2,63}$"
    },
    dkimSelector: {
      type: "string",
      minLength: 0,
      maxLength: 63,
      pattern: "^[a-zA-Z0-9_-]{0,63}$"
    }
  }, ["domain"]),
  output: object({
    domain: string(253),
    dnsStatus: choice("NOERROR", "NXDOMAIN", "SERVFAIL", "OTHER"),
    dnssecValidated: { type: "boolean" },
    aRecords: array(string(64), 16),
    aaaaRecords: array(string(64), 16),
    mxRecords: array(object({
      priority: integer(65535),
      exchange: string(253)
    }), 16),
    nsRecords: array(string(253), 16),
    caaRecords: array(string(256), 16),
    canReceiveMail: { type: "boolean" },
    spfPresent: { type: "boolean" },
    spfRecord: string(512),
    spfAllPolicy: choice("hardfail", "softfail", "neutral", "pass_all", "missing"),
    spfEstimatedLookups: integer(64),
    dmarcPresent: { type: "boolean" },
    dmarcPolicy: choice("reject", "quarantine", "none", "missing"),
    dmarcSubdomainPolicy: string(16),
    dmarcPct: integer(100, -1),
    dmarcRecord: string(512),
    dkimCheckedSelectors: array(string(63), 8),
    dkimFoundSelectors: array(string(63), 8),
    spoofingRisk: choice("low", "medium", "high", "critical"),
    mailSecurityScore: integer(100),
    issues: array(string(140), 16),
    recommendations: array(string(160), 8),
    resolver: string(64)
  }),
  exampleInput,
  exampleOutput,
  exampleSha256: "6c4edb810dc80bb7e81eaa4ecaec652828dc05958c9416a6cd07ff28c9018b42",
  validateInput: validateDomainAuditInput,
  run: auditDomainDns
};
