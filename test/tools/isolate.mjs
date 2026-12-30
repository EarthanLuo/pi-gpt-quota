// Loaded before the CLI. Refuse to run outside the disposable, synthetic profile.
import assert from "node:assert/strict";
import fs from "node:fs";
import child from "node:child_process";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { credential, now, sample, usage, outlook } from "../fixtures.ts";

const env = process.env, root = dirname(process.cwd()), home = join(root, "home"), agent = join(home, "agent");
assert.match(basename(root), /^quota-[\w-]+$/);
assert.equal(dirname(root), resolve(import.meta.dirname, "../../outputs"));
assert.equal(homedir(), home);
assert.equal(tmpdir(), join(root, "temp"));
assert.equal(env.PI_CODING_AGENT_DIR, agent);
assert.equal(env.PI_OFFLINE, "1");
assert.ok(process.argv.includes("--offline"));
const log = event => fs.appendFileSync(join(root, "events"), `${event}\n`);
function deny() {
	log("blocked");
	throw new Error("Unexpected I/O");
}
for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
	for (const name of Object.getOwnPropertyNames(api)) if (/^(lookup|resolve|reverse)/.test(name)) api[name] = deny;
}
net.Socket.prototype.connect = net.connect = net.createConnection = tls.connect = deny;
net.Server.prototype.listen = dgram.createSocket = deny;
globalThis.WebSocket = class { constructor() { deny(); } };
globalThis.fetch = async () => deny();
for (const name of ["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork"]) {
	child[name] = file => {
		// Pi probes local tools at startup. Never execute even these.
		if (!["where", "git", "rg", "fd", "fdfind"].includes(file)) deny();
		const error = Object.assign(new Error("Unavailable"), { code: "ENOENT" });
		if (name === "spawnSync") return { error, status: null };
		throw error;
	};
}
// Pi normally cleans a native quarantine directory next to its installation on Windows.
for (const [api, name] of [[fs, "rm"], [fs, "rmSync"], [fs.promises, "rm"]]) {
	const remove = api[name];
	api[name] = (path, ...args) => {
		if (basename(path) === ".pi-native-quarantine") return;
		if (!resolve(path).startsWith(root + sep)) deny();
		return remove(path, ...args);
	};
}
syncBuiltinESMExports();
const sdk = await import(pathToFileURL(join(dirname(process.argv[1]), "index.js")).href);
assert.equal(sdk.VERSION, "1.12.0");
assert.equal(sdk.getAgentDir(), agent);
// Set after Pi captures the original fetch; its HTTP dispatcher preserves this override.
let personal = 0;
globalThis.fetch = async (url, options) => {
	const headers = new Headers(options?.headers);
	if (env.PI_OFFLINE || options?.redirect !== "error" || options?.credentials !== "omit") deny();
	if (url === usage) {
		if (headers.get("authorization") !== `Bearer ${credential().access}` || headers.get("chatgpt-account-id") !== "synthetic") deny();
		log("quota");
		if (++personal === 2) return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
	} else if (url === outlook && [...headers.keys()].join() === "accept,user-agent") log("forecast");
	else deny();
	return sample(url);
};
// CLI still starts offline. Only the test session hook can expose the fake transport.
globalThis.quotaFixture = { log, now };
log("isolated");
