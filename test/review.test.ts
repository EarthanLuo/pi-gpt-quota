import assert from "node:assert/strict";
import test from "node:test";
import { host, flush } from "./host.mjs";
import { now, outlook, sample } from "./fixtures.ts";
import { detailRows, statusLines } from "../src/view.ts";

const { default: quota } = await import("../index.ts");

test("observing offline during an explicit refresh cancels a stalled stream without a new request", async t => {
	let cancelled = false;
	const h = host(t, () => new Response(new ReadableStream({ cancel() { cancelled = true; } })));
	quota(h.pi);
	h.emit("session_start"); await flush();
	assert.match(h.widget(), /Loading/);
	process.env.PI_OFFLINE = "true";
	try {
		const opened = h.command(); h.key("down", "confirm", "confirm");
		assert.match(h.dialog(), /cannot refresh/);
		await h.advance(3600_000);
		assert.equal(h.timers.size, 0);
		assert.ok(cancelled);
		assert.deepEqual(h.stats.calls, [outlook]);
		assert.match(h.widget(), /Offline/);
		h.key("cancel", "cancel"); await opened;
	} finally { delete process.env.PI_OFFLINE; h.emit("session_shutdown"); }
});

test("a wall clock rollback preserves the monotonic floor and does not freeze the next deadline", async t => {
	const h = host(t);
	quota(h.pi);
	h.emit("session_start"); h.jump(-3600_000); await flush();
	const opened = h.command(); h.key("down", "confirm", "confirm");
	assert.match(h.dialog(), /cooling down/);
	await h.advance(60_000);
	h.key("confirm"); await flush();
	assert.equal(h.stats.calls.length, 2);
	h.jump(-3600_000);
	await h.advance(900_000);
	assert.equal(h.stats.calls.length, 3);
	h.emit("session_shutdown"); await opened;
});

test("wall correction keeps HTTP-date absolute while relative cooldown remains monotonic", async t => {
	for (const [retry, delay] of [[new Date(now + 3660_000).toUTCString(), 60_000], ["120", 120_000]] as const) {
		await t.test(`retry after ${delay / 1000}s`, async sub => {
			let count = 0;
			const h = host(sub, () => ++count === 1 ?
				new Response(null, { status: 429, headers: { "retry-after": retry } }) : sample());
			quota(h.pi);
			h.emit("session_start"); await flush();
			h.jump(3600_000);
			const opened = h.command(); h.key("down", "confirm", "confirm");
			assert.match(h.dialog(), /cooling down/);
			await h.advance(delay - 1);
			assert.equal(count, 1);
			await h.advance(1);
			assert.equal(count, 2);
			h.emit("session_shutdown"); await opened;
		});
	}
});

test("a failed mount or redraw does not strand forecast work or leak host errors", async t => {
	const h = host(t);
	quota(h.pi);
	const setWidget = h.ctx.ui.setWidget;
	h.ctx.ui.setWidget = (...args: Parameters<typeof setWidget>) => {
		setWidget(...args);
		if (args[1]) throw new Error("private details");
	};
	assert.throws(() => h.emit("session_start"), { message: "Unable to start the community forecast widget." });
	assert.equal(h.widget(), undefined);
	assert.equal(h.timers.size + h.stats.calls.length, 0);
	h.ctx.ui.setWidget = setWidget;
	h.tui.requestRender = () => { throw new Error("stale UI"); };
	h.emit("session_start"); h.widget(); await flush();
	assert.match(h.widget(), /84\/100/);
	h.emit("session_shutdown");
	assert.equal(h.timers.size, 0);
});

test("invisible refresh confirmation cannot be activated; a tiny screen still permits Esc", async t => {
	const h = host(t);
	quota(h.pi);
	h.emit("session_start"); await h.advance(70_000);
	const opened = h.command();
	h.key("down", "confirm");
	assert.match(h.dialog(16), /Esc Back/);
	assert.ok(h.dialog(1).length <= 1);
	h.key("confirm", "cancel", "cancel"); await opened;
	assert.deepEqual(h.stats.calls, [outlook]);
	h.emit("session_shutdown");
});

test("fresh independent forecast odds survive a deadline without carrying the score", () => {
	const state = { data: { when: { kind: "deadline" as const, at: now }, p24: 0, p48: 20, commitmentScore: 90 } };
	const line = statusLines(state, now, { fg: (_, text) => text }, text => text)[0];
	for (const view of [line, detailRows(state, now).join("\n")]) {
		assert.match(view, /24h 0% \/ 48h 20%/);
		assert.doesNotMatch(view, /90\/100|Forecast deadline/);
	}
});
