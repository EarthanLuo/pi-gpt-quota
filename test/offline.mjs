// Test process only: online extension code runs against synthetic fetch, never live I/O or auth files.
import fs from "node:fs";
import { Server, Socket } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

function deny() { throw new Error("Unexpected external I/O in synthetic test"); }
Socket.prototype.connect = Server.prototype.listen = deny;
globalThis.fetch = async () => deny();
export let authFileAccesses = 0;
for (const api of [fs, fs.promises]) {
	for (const name of ["open", "openSync", "readFile", "readFileSync", "writeFile", "writeFileSync", "createReadStream", "createWriteStream"]) {
		const original = api[name];
		if (!original) continue;
		api[name] = function (path, ...args) {
			const file = path instanceof URL ? fileURLToPath(path) : Buffer.isBuffer(path) ? path.toString() : path;
			if (typeof file === "string" && /(?:^|[\\/])(?:auth|credentials)\.json$/i.test(file)) {
				authFileAccesses++;
				deny();
			}
			return original.call(this, path, ...args);
		};
	}
}
syncBuiltinESMExports();
delete process.env.PI_OFFLINE;
delete process.env.PI_SUBAGENT_CHILD;
