// Compare the 0.3.0 entry point with itself, with and without unrelated host activity.
// Run with the offline preload (see DEVELOPMENT.md); no historical checkout or credentials needed.
import assert from "node:assert/strict";
import { mock } from "node:test";
import "./offline.mjs";
import { host, flush } from "./host.mjs";
import { outlook } from "./fixtures.ts";

const { default: main } = await import("../index.ts");
async function run(busy) {
	const h = host({ mock });
	const checked = () => assert.match(h.widget(), /Community forecast by tomorrow 06:30 signal 84\/100/);
	try {
		main(h.pi);
		h.emit("session_start");
		await flush();
		checked();
		const initial = h.stats.renders;
		for (let i = 1; i < 180; i++) {
			await h.advance(20_000);
			if (busy) {
				h.switchAccount(i % 2 ? "A" : "B");
				h.emit("model_select");
				h.emit("agent_settled");
			}
			checked();
		}
		await h.advance(19_999);
		const { wakes, renders, calls } = h.stats;
		assert.deepEqual(calls, Array(4).fill(outlook));
		h.assertIsolated();
		assert.equal(h.listeners.size, 0);
		h.emit("session_shutdown");
		assert.equal(h.timers.size, 0);
		return { requests: calls.length, wakes, redrawsAfterStartup: renders - initial };
	} finally { mock.restoreAll(); }
}
const idle = await run(false);
assert.deepEqual(idle, { requests: 4, wakes: 3, redrawsAfterStartup: 0 });
for (let i = 0; i < 5; i++) {
	assert.deepEqual(await run(false), idle);
	assert.deepEqual(await run(true), idle);
}
console.log("Six idle and five busy synthetic hours matched:", idle);
