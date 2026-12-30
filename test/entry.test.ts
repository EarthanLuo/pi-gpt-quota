import assert from "node:assert/strict";
import test from "node:test";
import { host, flush } from "./host.mjs";
import { now, outlook, sample } from "./fixtures.ts";
import { visibleWidth } from "./tui-stub.mjs";
import { deadline } from "../src/monitor.ts";
import { parseForecast } from "../src/data.ts";

const { default: quota } = await import("../index.ts");

test("one root command even with arguments; browsing all pages after the floor is read-only", async t => {
	const h = host(t);
	quota(h.pi);
	assert.deepEqual([...h.commands.keys()], ["quota"]);
	assert.deepEqual([...h.handlers.keys()], ["session_start", "session_shutdown"]);
	assert.equal(h.timers.size, 0);
	h.emit("session_start");
	await h.advance(70_000);
	const opened = h.command("refresh everything");
	assert.match(h.dialog(), /Codex Reset · Local cache\n.*Community forecast.*\n.*Refresh/);
	assert.doesNotMatch(h.dialog(), /everything|personal|account|login|both|\/gpt/i);
	h.key("confirm");
	assert.match(h.dialog(), /Source · codex-reset\.com \(community, unofficial\)/);
	assert.match(h.dialog(), /Commitment score · 84\/100.*not a probability/);
	assert.match(h.dialog(), /Model probability · 24h 22% \/ 48h 39%/);
	h.tui.terminal.rows = 17;
	for (let i = 0; i < 40; i++) {
		for (const row of h.dialog(24).split("\n")) assert.ok(visibleWidth(row) <= 24);
		h.key("down");
	}
	assert.match(h.dialog(24), /Next scheduled/);
	h.key("cancel", "down", "confirm");
	assert.match(h.dialog(), /Refresh forecast/);
	h.key("cancel");
	assert.match(h.dialog(), /Local cache/);
	h.key("cancel");
	await opened;
	assert.equal(h.dialog(), undefined);
	assert.deepEqual(h.stats.calls, [outlook]);
	h.emit("session_shutdown");
});

test("account switches, model selection and settle are invisible to cache, menu and in-flight jobs", async t => {
	const gate = Promise.withResolvers<Response>();
	let slow: AbortSignal | undefined;
	let calls = 0;
	const h = host(t, (url: string, init: RequestInit) => {
		if (++calls === 1) return sample(url);
		slow = init.signal!;
		return gate.promise;
	});
	quota(h.pi);
	h.switchAccount("A");
	h.emit("session_start");
	await h.advance(70_000);
	const opened = h.command(); h.key("confirm");
	const before = [h.widget(), h.dialog(), h.stats.renders, [...h.timers]];
	h.switchAccount("B"); h.emit("model_select"); h.emit("agent_settled");
	await h.advance(150);
	assert.equal(h.account, "B");
	assert.deepEqual([h.widget(), h.dialog(), h.stats.renders, [...h.timers]], before);
	assert.equal(calls, 1);
	h.key("cancel", "down", "confirm", "confirm", "cancel", "up", "confirm");
	assert.equal(calls, 2);
	assert.match(h.dialog(), /Refreshing…/);
	const pending = [h.widget(), h.dialog(), h.stats.renders, [...h.timers]];
	for (let i = 0; i < 100; i++) {
		h.switchAccount(i % 2 ? "A" : "B"); h.emit("model_select"); h.emit("agent_settled");
	}
	await h.advance(150);
	assert.equal(h.account, "A");
	assert.equal(slow?.aborted, false);
	assert.deepEqual([h.widget(), h.dialog(), h.stats.renders, [...h.timers]], pending);
	assert.equal(h.listeners.size, 0);
	gate.resolve(Response.json({ probabilities: { rounded_24h: 11 } }));
	await flush();
	assert.match(h.dialog(), /Model probability · 24h 11%/);
	assert.match(h.dialog(), /Last read .* · changed/);
	assert.deepEqual(h.stats.calls, [outlook, outlook]);
	h.emit("session_shutdown"); await opened;
});

test("session replacement and repeated shutdown retire the widget, menu, alarms, and pending jobs", async t => {
	const signals: AbortSignal[] = [];
	const pending: Array<ReturnType<typeof Promise.withResolvers<Response>>> = [];
	const h = host(t, (_: string, init: RequestInit) => {
		signals.push(init.signal!);
		const next = Promise.withResolvers<Response>(); pending.push(next);
		return next.promise;
	});
	quota(h.pi);
	for (const reason of ["startup", "new", "resume", "reload", "fork"]) {
		h.emit("session_start", { reason });
		assert.equal(signals.filter(s => !s.aborted).length, 1);
		assert.match(h.widget(), /Loading/);
		const opened = h.command();
		if (reason === "startup") { void opened; continue; }
		pending.at(-2)?.resolve(sample()); await flush();
		assert.match(h.widget(), /Loading/);
		h.emit("session_shutdown", { reason });
		h.emit("session_shutdown"); await opened;
		assert.equal(h.timers.size, 0);
		assert.equal(h.widget(), undefined);
		assert.ok(signals.every(s => s.aborted));
	}
	const before = signals.length;
	for (const job of pending) job.resolve(sample());
	await h.advance(3600_000);
	assert.equal(signals.length, before);
});

test("no work in child, RPC, print, JSON, or UI-less modes; offline menus never connect", async t => {
	const h = host(t);
	process.env.PI_SUBAGENT_CHILD = "1";
	try { quota(h.pi); assert.equal(h.commands.size + h.handlers.size, 0); }
	finally { delete process.env.PI_SUBAGENT_CHILD; }
	quota(h.pi);
	for (const mode of ["rpc", "print", "json", "tui"]) {
		h.ctx.mode = mode;
		h.ctx.hasUI = mode !== "tui";
		h.emit("session_start");
		await h.command();
		assert.equal(h.widget(), undefined);
	}
	h.ctx.hasUI = true;
	process.env.PI_OFFLINE = "yes";
	try {
		h.emit("session_start");
		assert.equal(h.widget(), undefined);
		const opened = h.command();
		assert.match(h.dialog(), /Offline/);
		h.key("down", "confirm", "confirm");
		assert.match(h.dialog(), /cannot refresh/);
		h.emit("session_shutdown");
		await opened;
		assert.equal(h.timers.size + h.stats.calls.length, 0);
	} finally { delete process.env.PI_OFFLINE; }
});

test("no redundant widget redraw on an unchanged forecast; width fallbacks keep whole segments", async t => {
	const h = host(t);
	quota(h.pi);
	h.emit("session_start");
	await flush();
	for (let width = 0; width < 160; width++) {
		const line = h.widget(width);
		assert.ok(visibleWidth(line) <= width);
		if (width >= 32) assert.match(line, /Forecast by (?:tmrw|tomorrow) 06:30/i);
		if (/signal/.test(line)) assert.match(line, /signal 84\/100/);
	}
	assert.match(h.widget(), /codex-reset\.com/);
	await h.advance(900_000);
	assert.equal(h.stats.renders, 0);
	assert.deepEqual(h.stats.calls, [outlook, outlook]);
	const opened = h.command(); h.key("confirm");
	assert.match(h.dialog(), /Last read .* · unchanged/);
	h.emit("session_shutdown"); await opened;
});

test("calendar wakes are local across DST transitions and not network deadlines", () => {
	const prev = process.env.TZ;
	try {
		for (const [zone, hours] of [["UTC", 24], ["America/New_York", 23], ["Asia/Shanghai", 24]] as const) {
			process.env.TZ = zone;
			const midnight = new Date(2030, 2, 10).getTime();
			const data = parseForecast({ teased_window: { target_at: "2030-03-14T03:00:00Z" } }, midnight);
			assert.equal(deadline({ data }, midnight) - midnight, hours * 3600_000);
		}
	} finally { if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev; }
});
