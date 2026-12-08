import type { Endpoint } from "./endpoints/index.ts";
import { Closed } from "./guards.ts";
import { matches, record } from "./schema.ts";
import { InvalidProductInput } from "./endpoints/fields.ts";

export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
}

export async function prepare(e: Endpoint, input: Record<string, unknown>) {
  let data;
  try { data = await e.run(input); }
  catch (error) { if (error instanceof InvalidProductInput) throw error; throw new Closed("product_unavailable"); }
  if (!matches(e.output, data)) throw new Closed("invalid_product_output");
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(data)));
  if (bytes.length > 16_384) throw new InvalidProductInput("product_too_large");
  const sum = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(sum), v => v.toString(16).padStart(2, "0")).join("");
  return { data, provenance: { source: e.source, fetched_at: new Date().toISOString(), block_or_version: e.version, sha256 } };
}

// The signed bearer proof is required to reopen the bounded result on an identical retry.
export async function receiptKey(signature: string) {
  const key = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("x402-receipt/v1/" + signature));
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function seal(key: CryptoKey, value: object) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  const joined = new Uint8Array(12 + bytes.byteLength);
  joined.set(iv); joined.set(new Uint8Array(bytes), 12);
  return joined.buffer;
}
export async function reopen(key: CryptoKey, blob: ArrayBuffer) {
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.slice(0, 12) }, key, blob.slice(12));
  return JSON.parse(new TextDecoder().decode(bytes)) as Awaited<ReturnType<typeof prepare>>;
}
