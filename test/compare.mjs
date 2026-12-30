// Usage: node --experimental-strip-types test/compare.mjs [--baseline-only]
import assert from "node:assert/strict";
import { mock } from "node:test";
import { host, flush } from "./host.mjs";
import { usage, outlook } from "./fixtures.ts";

delete process.env.PI_OFFLINE;
delete process.env.PI_SUBAGENT_CHILD;
const versions = { before: (await import("../outputs/baseline/index.ts")).default };
if (!process.argv.includes("--baseline-only")) versions.after = (await import("../index.ts")).default;
async function run(main, mode) {
	const h = host({ mock });
	let auth = 0;
	const resolve = h.ctx.modelRegistry.getProviderAuth;
	h.ctx.modelRegistry.getProviderAuth = async () => { auth++; return resolve(); };
	const checked = () => {
		const row = h.widget();
		assert.match(row, /8%.+68%/);
		assert.match(row, /06:30/);
	};
	try {
		main(h.pi);
		h.emit("session_start");
		assert.match(h.widget(), /GPT/);
		await flush();
		checked();
		const startupRenders = h.stats.renders;
		if (mode === "browse") {
			await h.advance(70_000);
			const opened = h.command();
			await flush();
			if (h.dialog()) h.key("confirm", "cancel", "cancel");
			await opened;
		} else {
			for (let i = 1; i < 180; i++) {
				await h.advance(20_000);
				if (mode === "busy") h.emit("agent_settled", { aborted: false });
				await flush();
				checked();
			}
			await h.advance(19_999);
		}
		checked();
		const { wakes, renders, calls } = h.stats;
		const quota = calls.filter(url => url === usage).length;
		const forecast = calls.filter(url => url === outlook).length;
		assert.equal(calls.length, quota + forecast);
		h.emit("session_shutdown");
		assert.equal(h.timers.size, 0);
		return { quota, forecast, auth, wakes, startupRenders, subsequentRenders: renders - startupRenders };
	} finally { mock.restoreAll(); }
}
for (const mode of ["idle", "busy", "browse"]) {
	const results = {};
	for (let i = 0; i < 5; i++) {
		for (const [label, main] of Object.entries(versions)) {
			const sample = await run(main, mode);
			if (i) assert.deepEqual(sample, results[label]);
			results[label] = sample;
		}
	}
	console.log(mode, "5 identical trials per version", results);
}
