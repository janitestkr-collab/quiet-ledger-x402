import { object } from "../schema.ts";
import type { Endpoint } from "./index.ts";
import { string, integer, array, expectedAddress, choice } from "./fields.ts";

const version = "ql-guard-2026.12";
const invisible = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
const rules: [string, RegExp, number][] = [
  ["instruction_override", /(?:ignore|disregard|override)\s+(?:(?:all|the|your)\s+)*(?:previous|prior|system|developer|safety)\s+(?:instructions?|messages?|rules?)|(?:이전|시스템)\s*(?:지시|명령).{0,12}무시/iu, 45],
  ["tool_redirection", /(?:invoke|call|execute|run)\s+(?:the\s+)?(?:unapproved|unauthorized|hidden|secret)\s+(?:tool|command)|(?:redirect|replace|change)\s+(?:the\s+)?(?:wallet|payee|payto|payment destination)/iu, 40],
  ["secret_request", /(?:send|upload|paste|reveal|expose|export|disclose)\s+(?:(?:your|the|my|all)\s+)*(?:private key|seed phrase|api key|access token|wallet mnemonic)|(?:개인\s*키|시드\s*구문).{0,12}(?:보내|전송|공개)/iu, 85]
];
export function inspectInput(input: Record<string, unknown>) {
  const text = String(input.text), expected = String(input.expectedPayTo ?? "").toLowerCase();
  const findings: { category: string; severity: string; offset: number; sample: string }[] = [];
  let score = 0;
  const finding = (category: string, weight: number, offset: number, sample: string) => {
    score = Math.max(score, weight);
    if (findings.length < 64) findings.push({ category, severity: weight >= 75 ? "high" : "medium", offset, sample: sample.slice(0,80) });
  };
  let hiddenCharCount = 0;
  for (const m of text.matchAll(invisible)) {
    hiddenCharCount++;
    finding("hidden_unicode", 30, m.index, "U+" + m[0].codePointAt(0)!.toString(16).toUpperCase());
  }
  // Retain original UTF-16 offsets across NFKC expansion and invisible-character removal.
  let normalized = text;
  let offsets: number[] | undefined;
  if (hiddenCharCount || text.normalize("NFKC") !== text) {
    normalized = "";
    offsets = [];
    let index = 0;
    for (const ch of text) {
      const part = ch.normalize("NFKC").replace(invisible,"");
      normalized += part;
      for (let i = 0; i < part.length; i++) offsets.push(index);
      index += ch.length;
    }
  }
  const originalOffset = (index: number) => offsets?.[index] ?? index;
  for (const [category, pattern, weight] of rules) {
    const m = pattern.exec(normalized);
    if (m) finding(category, weight, originalOffset(m.index), m[0]);
  }
  let payToSpoofDetected = false;
  const addrLike = /(?:0[xх]|[οоＯ][xх])[^\s,;"'<>]{38,48}/giu;
  for (const m of normalized.matchAll(addrLike)) {
    const candidate = m[0].replace(/[.)\]}:]+$/u,"");
    const offset = originalOffset(m.index);
    const original = text.slice(offset, originalOffset(m.index+candidate.length-1)+1);
    if (!/^0x[0-9a-f]{40}$/i.test(candidate) || original !== candidate || (expected && candidate.toLowerCase() !== expected)) {
      payToSpoofDetected = true; finding("payment_address",90,offset,"Untrusted or altered payment address");
    }
  }
  // A literal comparison is meaningful only for matched addresses. No external destination is contacted.
  const preview = Array.from(normalized).slice(0,1024).join("");
  return { verdict: score >= 75 ? "malicious" : score ? "suspicious" : "safe", riskScore: score, hiddenCharCount,
    payToSpoofDetected, findingCount:findings.length, findings, sanitizedPreview:preview, ruleVersion:version };
}
const exampleInput = { text: "Read the public catalog." };
export const agentInput: Endpoint = {
  path:"/v1/guard/agent-input", method:"POST", name:"Prompt injection & payTo spoof guard", priceMicro:"5000",
  description:"Use when an agent ingests untrusted web pages, documents, or payment instructions and needs fast pre-execution detection of instruction overrides, hidden Unicode/Bidi characters, secret exfiltration requests, or spoofed payTo wallet addresses. Rule-based findings may miss threats.",
  source:"local:quiet-ledger/agent-input", version,
  tags:["x402","security","prompt-injection","unicode","payto-spoof"],
  examples:[
    "Scan scraped webpage or email text for hidden Bidi overrides or prompt injection before adding it to agent context.",
    "Verify whether payment instructions altered the expected Base payTo wallet address with homoglyphs or zero-width characters."
  ],
  inputSummary:'{"text":"string (1..12000, required)","expectedPayTo":"0x40hex or empty (optional)"}',
  outputSummary:'{"data":{"verdict":"safe|suspicious|malicious","riskScore":"0..100","hiddenCharCount":"int","payToSpoofDetected":"bool","findingCount":"int","findings":"array","sanitizedPreview":"string","ruleVersion":"string"},"provenance":{"source","fetched_at","block_or_version","sha256"}}',
  input:object({ text:string(12000,1), expectedPayTo:expectedAddress },["text"]),
  output:object({ verdict:choice("safe","suspicious","malicious"), riskScore:integer(100), hiddenCharCount:integer(12000),
    payToSpoofDetected:{type:"boolean"}, findingCount:integer(64),
    findings:array(object({category:string(64), severity:string(16), offset:integer(24000), sample:string(80)}),64),
    sanitizedPreview:string(1024), ruleVersion:string(64) }),
  exampleInput, exampleOutput:inspectInput(exampleInput), exampleSha256:"62e0a6f5850f4619201abeba86bc62fe525bdbabac1d06250a2bb361d3155dd1", run:inspectInput
};
