// Test process only. Exercise the online path under stubs, never under a live transport.
import { Server, Socket } from "node:net";
function deny() { throw new Error("Unexpected external I/O in synthetic test"); }
Socket.prototype.connect = Server.prototype.listen = deny;
globalThis.fetch = async () => deny();
delete process.env.PI_OFFLINE;
delete process.env.PI_SUBAGENT_CHILD;
