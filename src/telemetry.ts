export type Metric = "402_offered" | "verify_ok" | "settle_ok" | "settle_fail";

export function initTelemetry(sql: SqlStorage) {
  sql.exec("CREATE TABLE IF NOT EXISTS metrics (endpoint TEXT PRIMARY KEY, offered INTEGER NOT NULL DEFAULT 0, verify_ok INTEGER NOT NULL DEFAULT 0, settle_ok INTEGER NOT NULL DEFAULT 0, settle_fail INTEGER NOT NULL DEFAULT 0, revenue_micro INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID");
  sql.exec("CREATE TABLE IF NOT EXISTS wallets (endpoint TEXT, wallet_hash TEXT, purchases INTEGER NOT NULL, PRIMARY KEY(endpoint,wallet_hash)) WITHOUT ROWID");
  sql.exec("CREATE TABLE IF NOT EXISTS daily_events (day TEXT, endpoint TEXT, price_micro TEXT, event TEXT, total INTEGER NOT NULL, PRIMARY KEY(day,endpoint,price_micro,event)) WITHOUT ROWID");
  sql.exec("CREATE TABLE IF NOT EXISTS daily_buyers (day TEXT, endpoint TEXT, wallet_hash TEXT, purchases INTEGER NOT NULL, PRIMARY KEY(day,endpoint,wallet_hash)) WITHOUT ROWID");
  sql.exec("CREATE TABLE IF NOT EXISTS hashing (id INTEGER PRIMARY KEY, secret BLOB NOT NULL)");
  sql.exec("INSERT OR IGNORE INTO hashing VALUES(1,randomblob(32))");
  sql.exec(`CREATE VIEW IF NOT EXISTS endpoint_metrics AS
    SELECT endpoint, offered AS "402_offered", verify_ok, settle_ok, settle_fail, revenue_micro,
      (SELECT COUNT(*) FROM wallets w WHERE w.endpoint=m.endpoint) AS unique_wallets,
      (SELECT COUNT(*) FROM wallets w WHERE w.endpoint=m.endpoint AND w.purchases>1) AS repeat_wallets
    FROM metrics m`);
}

export async function loadHashKey(sql: SqlStorage) {
  const secret = sql.exec<{ secret: ArrayBuffer }>("SELECT secret FROM hashing WHERE id=1").one().secret;
  return crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function digest(key: CryptoKey, fields: unknown[]) {
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(fields)));
  return Array.from(new Uint8Array(bytes), v => v.toString(16).padStart(2, "0")).join("");
}

export function count(sql: SqlStorage, endpoint: string, event: Metric, price: string) {
  const column = event === "402_offered" ? "offered" : event;
  sql.exec("INSERT INTO daily_events VALUES(?,?,?,?,1) ON CONFLICT(day,endpoint,price_micro,event) DO UPDATE SET total=total+1", new Date().toISOString().slice(0,10), endpoint, price, event);
  sql.exec(`INSERT INTO metrics(endpoint,${column}) VALUES(?,1) ON CONFLICT(endpoint) DO UPDATE SET ${column}=${column}+1`, endpoint);
}

export function complete(storage: DurableObjectStorage, endpoint: string, nonceKey: string, tx: string, wallet: string, amount: string, sealed: ArrayBuffer) {
  storage.transactionSync(() => {
    const updated = storage.sql.exec("UPDATE purchases SET tx=?,sealed=? WHERE nonce_key=? AND tx IS NULL RETURNING nonce_key", tx, sealed, nonceKey);
    if (!updated.toArray().length) throw new Error("reservation_missing");
    count(storage.sql, endpoint, "settle_ok", amount);
    storage.sql.exec("INSERT INTO daily_buyers VALUES(?,?,?,1) ON CONFLICT(day,endpoint,wallet_hash) DO UPDATE SET purchases=purchases+1", new Date().toISOString().slice(0,10), endpoint, wallet);
    storage.sql.exec("UPDATE metrics SET revenue_micro=revenue_micro+? WHERE endpoint=?", Number(amount), endpoint);
    storage.sql.exec("INSERT INTO wallets VALUES(?,?,1) ON CONFLICT(endpoint,wallet_hash) DO UPDATE SET purchases=purchases+1", endpoint, wallet);
  });
}
