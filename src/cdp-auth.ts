// Zero-dependency WebCrypto JWT Bearer builder for Coinbase CDP x402 Facilitator API.
// Supports Ed25519 (raw 32/64-byte base64 or PKCS#8 PEM) and ECDSA P-256 (PKCS#8 or SEC1 PEM).

const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
]);

const P256_ALG_ID = new Uint8Array([
  0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce,
  0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48,
  0xce, 0x3d, 0x03, 0x01, 0x07
]);

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64Decode(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "").replaceAll("-", "+").replaceAll("_", "/");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function derLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  if (len < 0x100) return new Uint8Array([0x81, len]);
  return new Uint8Array([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function hasBytes(haystack: Uint8Array, needle: readonly number[]): boolean {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function wrapSec1P256ToPkcs8(sec1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const privOctet = concatBytes(new Uint8Array([0x04]), derLength(sec1.length), sec1);
  const body = concatBytes(version, P256_ALG_ID, privOctet);
  return concatBytes(new Uint8Array([0x30]), derLength(body.length), body);
}

function normalizePemBody(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith("-----"))
    .join("");
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function importCdpSigningKey(secret: string): Promise<{ key: CryptoKey; alg: "EdDSA" | "ES256" }> {
  const trimmed = secret.trim();
  if (!trimmed) throw new Error("cdp_key_missing");

  const isPem = trimmed.includes("-----");
  if (isPem) {
    const der = base64Decode(normalizePemBody(trimmed));
    // Ed25519 OID: 1.3.101.112 -> 06 03 2b 65 70
    if (hasBytes(der, [0x06, 0x03, 0x2b, 0x65, 0x70])) {
      const key = await crypto.subtle.importKey("pkcs8", toArrayBuffer(der), "Ed25519", false, ["sign"]);
      return { key, alg: "EdDSA" };
    }
    // Try PKCS#8 ECDSA P-256 first, then wrap SEC1 EC P-256 into PKCS#8.
    try {
      const key = await crypto.subtle.importKey(
        "pkcs8",
        toArrayBuffer(der),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
      );
      return { key, alg: "ES256" };
    } catch {
      const pkcs8 = wrapSec1P256ToPkcs8(der);
      const key = await crypto.subtle.importKey(
        "pkcs8",
        toArrayBuffer(pkcs8),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign"]
      );
      return { key, alg: "ES256" };
    }
  }

  // Raw base64 Ed25519 secret from CDP (64-byte seed+pubkey or 32-byte seed).
  const decoded = base64Decode(trimmed);
  if (decoded.length === 64 || decoded.length === 32) {
    const seed = decoded.subarray(0, 32);
    const pkcs8 = concatBytes(ED25519_PKCS8_PREFIX, seed);
    const key = await crypto.subtle.importKey("pkcs8", toArrayBuffer(pkcs8), "Ed25519", false, ["sign"]);
    return { key, alg: "EdDSA" };
  }
  throw new Error("cdp_key_unsupported");
}

function randomNonceHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export async function buildCdpJwt(params: {
  apiKeyId: string;
  apiKeySecret: string;
  requestMethod: string;
  requestHost: string;
  requestPath: string;
  nowSec?: number;
  expiresInSec?: number;
}): Promise<string> {
  const { key, alg } = await importCdpSigningKey(params.apiKeySecret);
  const now = params.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = Math.min(120, Math.max(10, params.expiresInSec ?? 120));
  const uri = `${params.requestMethod.toUpperCase()} ${params.requestHost}${params.requestPath}`;

  const header = {
    alg,
    typ: "JWT",
    kid: params.apiKeyId,
    nonce: randomNonceHex()
  };
  const payload = {
    sub: params.apiKeyId,
    iss: "cdp",
    aud: ["cdp_service"],
    nbf: now,
    exp: now + ttl,
    uris: [uri]
  };

  const encoder = new TextEncoder();
  const signingInput = `${base64UrlEncode(encoder.encode(JSON.stringify(header)))}.${base64UrlEncode(encoder.encode(JSON.stringify(payload)))}`;
  const sigBuf = await crypto.subtle.sign(
    alg === "EdDSA" ? "Ed25519" : { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(signingInput)
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
}
