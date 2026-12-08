import { createRequire, stripTypeScriptTypes } from "node:module";
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import net from "node:net";
import http from "node:http";

const require = createRequire(import.meta.url);
export const root = fileURLToPath(new URL("../", import.meta.url));
export const origin = "https://quiet-ledger.test";
export const payTo = "0x" + "1".repeat(40);

export async function readConfig(filename) {
  const text = await readFile(path.join(root, filename), "utf8");
  const parsed = require("typescript").parseConfigFileTextToJson(filename, text);
  if (parsed.error) throw Error("Invalid local Wrangler configuration: " + filename);
  return parsed.config;
}

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function runtime(dir, mockPort, vars = {}, inject = false, configFile = "wrangler.jsonc") {
  const addr = "127.0.0.1";
  const port = await freePort();
  const config = await readConfig(configFile);
  const bindings = { ...config.vars, SALES_MODE: "free-only", PUBLIC_ORIGIN: origin, PAY_TO: payTo,
    FREE_CREDIT_BUDGET: "980", ...vars };
  const files = (await readdir(path.join(root, "src"), { recursive: true })).filter(f => f.endsWith(".ts"))
    .map(f => "src/" + f.replaceAll("\\", "/"));
  const main = config.main;
  const modules = [];
  for (const filename of [main, ...files.filter(f => f !== main)]) {
    let source = await readFile(path.join(root, filename), "utf8");

    // Test-only plugin exercises the same router preparation failure path without a live upstream.
    if (inject && filename === "src/endpoints/index.ts") {
      source += `\nendpoints.push({ ...endpoints[0], path:"/v1/test/upstream", async run(){throw Error("offline")} });`;
    }
    const leaf = filename.replaceAll("/", "_") + ".js";
    await writeFile(path.join(dir, leaf), stripTypeScriptTypes(source));
    modules.push(`(name = "${filename}", esModule = embed "${leaf}")`);
  }
  await mkdir(path.join(dir, "db"), { recursive: true });
  const settings = Object.entries(bindings).map(([name, value]) => `(name = "${name}", text = ${JSON.stringify(value)})`);
  const binding = config.durable_objects.bindings[0];
  const capnp = `using Workerd = import "/workerd/workerd.capnp";
  const config :Workerd.Config = (
    services = [
      (name = "seller", worker = (compatibilityDate = "${config.compatibility_date}", modules = [${modules}],
        globalOutbound = "facilitator", bindings = [${settings},
        (name = "${binding.name}", durableObjectNamespace = (className = "${binding.class_name}"))],
        durableObjectNamespaces = [(className = "${binding.class_name}", uniqueKey = "local-ledger", enableSql = true)],
        durableObjectStorage = (localDisk = "state"))),
      (name = "state", disk = (path = "db", writable = true)),
      (name = "facilitator", external = (address = "${addr}:${mockPort}", http = (style = proxy)))
    ], sockets = [(name = "local", address = "${addr}:${port}", http = (style = proxy), service = "seller")]
  );`;
  await writeFile(path.join(dir, "local.capnp"), capnp);
  const child = spawn(require("workerd").default, ["serve", "local.capnp"], {
    cwd: dir, stdio: ["ignore", "ignore", "pipe"], windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: dir, TMP: dir, TMPDIR: dir }
  });
  let logs = "";
  child.stderr.on("data", bytes => { logs = (logs + bytes).slice(-4096); });
  const exit = once(child, "exit");
  const stop = async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; };
  const deadline = Date.now() + 30_000;
  while (true) {
    if (child.exitCode !== null || Date.now() > deadline) { await stop(); throw Error(logs || "workerd startup timed out"); }
    const ready = await new Promise(resolve => {
      const s = net.connect(port, addr);
      s.once("connect", () => { s.destroy(); resolve(true); });
      s.once("error", () => resolve(false));
    });
    if (ready) break;
    await delay(75);
  }
  return { stop, async call(route, method = "GET", data, headers = {}, requestOrigin = origin) {
    const body = typeof data === "string" ? data : data === undefined ? undefined : JSON.stringify(data);
    return new Promise((resolve, reject) => {
      const req = http.request({ hostname: addr, port, agent: false, method, path: requestOrigin + route,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers } }, async res => {
        try {
          const chunks = [];
          for await (const buf of res) chunks.push(buf);
          const raw = Buffer.concat(chunks).toString("utf8");
          const value = res.headers["content-type"]?.includes("application/json") ? JSON.parse(raw) : raw;
          resolve({ status: res.statusCode, headers: res.headers, body: value });
        } catch (err) { reject(err); }
      });
      req.on("error", reject);
      req.setTimeout(15_000, () => req.destroy(Error("local request timed out")));
      req.end(body);
    });
  } };
}
