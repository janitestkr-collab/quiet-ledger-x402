import type { Endpoint } from "./index.ts";
import { object, record } from "../schema.ts";
import { address, BASE, USDC } from "../protocol.ts";
import { string, integer, array, choice, expectedAddress, InvalidProductInput } from "./fields.ts";

const version = "ql-x402-audit-2026.12";
const exampleInput = { challengeJson: '{"x402Version":2,"accepts":[]}', maxBudgetMicro:"5000", nowUnix:0 };
const isUsdc = (o: Record<string, unknown>) => o.scheme === "exact" && o.network === BASE && String(o.asset).toLowerCase() === USDC.toLowerCase();
function paymentTerms(value: unknown) {
  if (!record(value) || !Array.isArray(value.accepts)) return [];
  return value.accepts.filter(record);
}
function amountUsd(v: bigint) { return (v / 1000000n).toString() + "." + (v % 1000000n).toString().padStart(6,"0"); }

export function audit(input: Record<string, unknown>) {
  const issues: {code:string; severity:string; detail:string}[] = [];
  const issue = (code:string, severity:string, detail:string) => issues.push({code,severity,detail});
  let env: unknown;
  try { env=JSON.parse(String(input.challengeJson)); } catch { throw new InvalidProductInput("invalid_challenge_json"); }
  if (!record(env)) throw new InvalidProductInput("expected_challenge_object");
  let body: unknown = Object.hasOwn(env,"body") ? env.body : env;
  if (typeof body === "string") {
    try { body=JSON.parse(body); } catch { throw new InvalidProductInput("invalid_challenge_body"); }
  }
  if (!record(body)) throw new InvalidProductInput("invalid_challenge_body");
  if (body.x402Version !== 2) issue("version","high","Expected x402 version 2.");
  const offers=paymentTerms(body);
  const base=offers.filter(isUsdc);
  const method=(o:Record<string, unknown>) => record(o.extra) ? o.extra.assetTransferMethod ?? "eip3009" : "eip3009";
  const requiresPermit2Only=base.length>0 && base.every(o=>method(o)==="permit2");
  const candidates=base.filter(o=>method(o)==="eip3009");
  const expected=String(input.expectedPayTo ?? "").toLowerCase(), budget=BigInt(String(input.maxBudgetMicro));
  const validAmount=(v:unknown): v is string => typeof v==="string" && /^[1-9]\d{0,17}$/.test(v);
  const first=candidates.find(o=>validAmount(o.amount) && BigInt(o.amount)<=budget &&
    (!expected || String(o.payTo).toLowerCase()===expected) && address.test(String(o.payTo))) ?? candidates[0];
  if (!first) issue(requiresPermit2Only?"permit2_only":"missing_base_exact","high","No Base USDC EIP-3009 offer was found.");
  const selectedAmountMicro=first && validAmount(first.amount) ? first.amount : "";
  const n=selectedAmountMicro ? BigInt(selectedAmountMicro) : 0n;
  const withinBudget=!!selectedAmountMicro && n<=budget;
  if (first) {
    if (!selectedAmountMicro) issue("invalid_atomic_amount","high","Expected a positive decimal integer in micro-USDC.");
    else if (!withinBudget) issue("over_budget","high","The offer exceeds the supplied atomic-unit budget.");
    if (!address.test(String(first.payTo)) || /^0x0{40}$/i.test(String(first.payTo)) ||
        (expected && String(first.payTo).toLowerCase()!==expected)) issue("payee","high","Receiving address is invalid or differs from the expected payee.");
    if (!record(first.extra) || first.extra.name!=="USD Coin" || first.extra.version!=="2") issue("domain","medium","Base USDC signing-domain metadata is absent or unexpected.");
    if (!Number.isSafeInteger(first.maxTimeoutSeconds) || Number(first.maxTimeoutSeconds)<30) issue("window","medium","The payment timeout is absent or below 30 seconds.");
  }
  const headers=record(env.headers)?env.headers:{};
  const h=Object.entries(headers).find(([k])=>k.toLowerCase()==="payment-required")?.[1];
  if (typeof h==="string") {
    try {
      const decoded:unknown=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(h),c=>c.charCodeAt(0))));
      const terms=(v:unknown)=>paymentTerms(v).map(o=>[o.network,o.scheme,String(o.asset).toLowerCase(),o.amount,String(o.payTo).toLowerCase(),method(o),o.maxTimeoutSeconds,
        record(o.extra)?o.extra.name:null,record(o.extra)?o.extra.version:null]);
      if (!record(decoded) || decoded.x402Version!==body.x402Version || JSON.stringify(terms(decoded))!==JSON.stringify(terms(body)) ||
          (record(decoded.resource)?decoded.resource.url:null)!==(record(body.resource)?body.resource.url:null)) {
        issue("header_mismatch","high","Payment terms or resource differ between header and body.");
      }
    } catch { issue("invalid_header","high","PAYMENT-REQUIRED does not decode to a JSON challenge."); }
  } else issue("missing_header","medium","No PAYMENT-REQUIRED header was supplied for comparison.");
  if (!record(body.resource) || typeof body.resource.url!=="string" || !/^https:\/\//.test(body.resource.url)) issue("resource","medium","Missing HTTPS resource identifier.");
  const ext=record(body.extensions)?body.extensions.bazaar:null;
  if (!record(ext) || !record(ext.info) || !record(ext.schema) || !record(ext.schema.properties) ||
      !record(ext.schema.properties.input) || !record(ext.info.input)) issue("discovery","medium","Bazaar input declaration is absent or incomplete.");
  let expiresInSeconds=-1;
  const expiry=body.expiresAt ?? first?.expiresAt;
  if (expiry !== undefined) {
    const unix=typeof expiry==="number"?expiry: typeof expiry==="string" && /^\d{1,10}$/.test(expiry)?Number(expiry):Date.parse(String(expiry))/1000;
    if (Number.isFinite(unix)) {
      const nowSec = typeof input.nowUnix === "number" ? input.nowUnix : Math.floor(Date.now() / 1000);
      const remaining=Math.floor(unix)-nowSec;
      expiresInSeconds=Math.max(-86400,Math.min(864000,remaining));
      if (remaining<30) issue("expires_soon",remaining<=0?"high":"medium","Explicit expiry is past or less than 30 seconds away.");
    } else issue("expiry","medium","Explicit expiry could not be interpreted.");
  }
  const severe=issues.filter(i=>i.severity==="high").length;
  return { verdict:severe?"ABORT":issues.length?"HOLD":"CLEAR", safetyScore:Math.max(0,100-severe*40-(issues.length-severe)*10),
    supportsBaseEip3009:!!first, requiresPermit2Only, selectedAmountMicro, selectedAmountUsd:selectedAmountMicro?amountUsd(n):"",
    withinBudget, expiresInSeconds, issueCount:issues.length, issues, ruleVersion:version };
}
export const challengeAudit: Endpoint = {
  path:"/v1/x402/challenge-audit", method:"POST", name:"x402 EIP-3009 challenge audit", priceMicro:"5000", version,
  description:"Use when an agent receives an HTTP 402 payment challenge from an unfamiliar x402 seller and needs a deterministic CLEAR/HOLD/ABORT safety audit of Base USDC EIP-3009 terms, atomic micro-USDC budget cap, expected payTo address, header/body parity, Bazaar schema, and expiry before signing. For header parity, send challengeJson as a JSON envelope with headers and body. Unknown absolute expiry is -1.",
  source:"local:quiet-ledger/x402-v2-rules",
  tags:["x402","audit","eip3009","payment-safety","base-usdc"],
  examples:[
    "Audit an unknown seller's HTTP 402 response and PAYMENT-REQUIRED header before signing a Base USDC EIP-3009 authorization.",
    "Check whether a 402 quote stays within a maxBudgetMicro cap, matches expectedPayTo, and avoids Permit2-only or mismatched headers."
  ],
  inputSummary:'{"challengeJson":"string (JSON body or {headers,body} envelope, required)","maxBudgetMicro":"decimal string (required)","nowUnix":"int (optional; defaults to current UTC Unix)","expectedPayTo":"0x40hex or empty (optional)"}',
  outputSummary:'{"data":{"verdict":"CLEAR|HOLD|ABORT","safetyScore":"0..100","supportsBaseEip3009":"bool","requiresPermit2Only":"bool","selectedAmountMicro":"string","selectedAmountUsd":"string","withinBudget":"bool","expiresInSeconds":"int","issueCount":"int","issues":"array","ruleVersion":"string"},"provenance":{"source","fetched_at","block_or_version","sha256"}}',
  input:object({ challengeJson:string(12000,2), maxBudgetMicro:{type:"string",minLength:1,maxLength:18,pattern:"^[0-9]+$"},
    expectedPayTo:expectedAddress, nowUnix:integer(4102444800) },["challengeJson","maxBudgetMicro"]),
  output:object({ verdict:choice("CLEAR","HOLD","ABORT"),safetyScore:integer(100),supportsBaseEip3009:{type:"boolean"},
    requiresPermit2Only:{type:"boolean"},selectedAmountMicro:string(18),selectedAmountUsd:string(20),withinBudget:{type:"boolean"},
    expiresInSeconds:integer(864000,-86400),issueCount:integer(32),issues:array(object({code:string(64),severity:string(12),detail:string(160)}),32),ruleVersion:string(64) }),
  exampleInput, exampleOutput:audit(exampleInput), exampleSha256:"71d230b195ae1edf542c29252a13252a1a60fa3ebba53d5217a646ad408d9838", run:audit
};
