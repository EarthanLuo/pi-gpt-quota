import assert from "node:assert/strict";
import test from "node:test";
import { host, flush } from "./host.mjs";
import { now, outlook, sample, usage } from "./fixtures.ts";
import { visibleWidth } from "./tui-stub.mjs";
import { deadline } from "../src/monitor.ts";
import { parseForecast } from "../src/data.ts";

const { default: quota } = await import("../index.ts");

test("one root command even with arguments; browsing is read-only after all cooldowns", async t => {
	const h = host(t);
	quota(h.pi);
	assert.deepEqual([...h.commands.keys()], ["quota"]);
	assert.equal(h.timers.size, 0);
	h.emit("session_start");
	await h.advance(70_000);
	const start = h.stats.calls.slice();
	const opened = h.command("refresh everything");
	assert.match(h.dialog(), /GPT Quota · Local cache/);
	assert.doesNotMatch(h.dialog(), /everything/);
	h.key("confirm");
	assert.match(h.dialog(), /week quota · 68% left/);
	h.key("cancel", "down", "confirm");
	assert.match(h.dialog(), /Commitment score · 84\/100.*not a probability/);
	assert.match(h.dialog(), /Model probability · 24h 22% \/ 48h 39%/);
	h.tui.terminal.rows = 17;
	for (let i = 0; i < 40; i++) {
		for (const row of h.dialog(24).split("\n")) assert.ok(visibleWidth(row) <= 24);
		h.key("down");
	}
	assert.match(h.dialog(24), /Next scheduled/);
	h.key("cancel", "down", "confirm");
	assert.match(h.dialog(), /Personal only/);
	h.key("cancel");
	assert.match(h.dialog(), /Local cache/);
	h.key("cancel");
	await opened;
	assert.equal(h.dialog(), undefined);
	assert.deepEqual(h.stats.calls, start);
	assert.equal(start.length, 2);
	assert.deepEqual(h.stats.notifications, []);
	h.emit("session_shutdown");
});

test("manual, reset, settled and timer activity coalesce; forecast cannot hold the official view", async t => {
	const gate = Promise.withResolvers<Response>();
	let calls = 0;
	const h = host(t, (url: string) => {
		if (url === outlook) return ++calls === 1 ? sample(url) : gate.promise;
		return Response.json({ rate_limit: { primary_window: { limit_window_seconds: 3600, used_percent: 17,
			reset_at: now / 1000 + 60 } } });
	});
	quota(h.pi);
	h.emit("session_start");
	await h.advance(59_999);
	assert.match(h.widget(), /83%/);
	await h.advance(1);
	const opened = h.command();
	h.key("down", "down", "confirm", "down", "down");
	for (let i = 0; i < 100; i++) {
		h.emit("agent_settled");
		h.key("confirm");
	}
	assert.match(h.dialog(), /Personal: cooling down.*Community: joined/);
	assert.match(h.widget(), /Pending/);
	assert.doesNotMatch(h.widget(), /83%/);
	h.key("cancel", "up", "up", "confirm");
	assert.match(h.dialog(), /Personal quota · Pending/);
	assert.equal(h.stats.calls.filter((u: string) => u === usage).length, 2);
	assert.equal(calls, 2);
	gate.resolve(sample(outlook));
	await flush();
	h.key("cancel", "cancel");
	await opened;
	h.emit("session_shutdown");
});

test("open widget and details retire the previous identity before an uncooperative result", async t => {
	const gate = Promise.withResolvers<Response>();
	let slow: AbortSignal | undefined;
	let calls = 0;
	const h = host(t, (url: string, init: RequestInit) => {
		if (url === outlook) return sample(url);
		if (++calls === 2) { slow = init.signal!; return gate.promise; }
		return sample(url, calls === 1 ? 32 : 81);
	});
	quota(h.pi);
	h.emit("session_start");
	await h.advance(60_000);
	h.emit("agent_settled");
	await flush();
	const opened = h.command();
	h.key("confirm");
	assert.match(h.dialog(), /68%/);
	assert.match(h.widget(), /68%/);
	for (let i = 0; i < 100; i++) h.account();
	assert.equal(slow?.aborted, true);
	assert.doesNotMatch(h.widget() + h.dialog(), /68%|32%/);
	await h.advance(150);
	assert.match(h.dialog(), /19% left/);
	assert.match(h.dialog(), /account change/);
	assert.doesNotMatch(h.dialog(), /Last read .*changed/);
	gate.resolve(sample(usage, 1));
	await flush();
	assert.match(h.widget(), /19%/);
	assert.doesNotMatch(h.widget() + h.dialog(), /99%/);
	assert.equal(h.stats.calls.filter((u: string) => u === outlook).length, 1);
	assert.equal(calls, 3);
	h.emit("session_shutdown");
	await opened;
	assert.equal(h.dialog(), undefined);
});

test("an account event does not erase server backoff or refresh community data", async t => {
	let personal = 0;
	const h = host(t, (url: string) => url === usage && ++personal === 1 ?
		new Response(null, { status: 429, headers: { "Retry-After": "180" } }) : sample(url));
	quota(h.pi);
	h.emit("session_start");
	await flush();
	assert.match(h.widget(), /Rate limited/);
	h.account();
	await h.advance(179_999);
	const opened = h.command();
	h.key("down", "down", "confirm", "confirm");
	assert.match(h.dialog(), /cooling down/);
	assert.equal(personal, 1);
	await h.advance(1);
	assert.equal(personal, 2);
	assert.match(h.widget(), /68%/);
	assert.equal(h.stats.calls.length, 3);
	h.emit("session_shutdown");
	await opened;
});

test("new session, reload and repeated starts own one listener and leave no work after quit", async t => {
	const signals: AbortSignal[] = [];
	const h = host(t, (_: string, init: RequestInit) => {
		signals.push(init.signal!);
		return new Promise(() => {});
	});
	quota(h.pi);
	for (const reason of ["startup", "new", "resume", "reload", "fork"]) {
		h.emit("session_start", { reason });
		await flush();
		assert.equal(h.listeners.size, 1);
		assert.equal(signals.filter(s => !s.aborted).length, 2);
		assert.match(h.widget(), /Loading/);
		if (reason === "startup") continue;
		h.emit("session_shutdown", { reason });
		h.emit("session_shutdown");
		assert.equal(h.timers.size + h.listeners.size, 0);
		assert.equal(h.widget(), undefined);
		assert.ok(signals.every(s => s.aborted));
	}
	const before = signals.length;
	h.account(); h.emit("agent_settled");
	await h.advance(3600_000);
	assert.equal(signals.length, before);
});

test("no callbacks in child, RPC, print, JSON, or UI-less modes; offline menus never connect", async t => {
	const h = host(t);
	process.env.PI_SUBAGENT_CHILD = "1";
	try { quota(h.pi); assert.equal(h.commands.size, 0); }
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
		const opened = h.command();
		assert.match(h.dialog(), /Offline/);
		h.key("down", "down", "confirm", "confirm");
		assert.match(h.dialog(), /cannot refresh/);
		h.emit("session_shutdown");
		await opened;
		assert.equal(h.listeners.size + h.timers.size + h.stats.calls.length, 0);
	} finally { delete process.env.PI_OFFLINE; }
});

test("login and unsupported providers pause automatic quota; community still runs without companions", async t => {
	const h = host(t);
	quota(h.pi);
	h.ctx.modelRegistry.getProviderAuth = async () => undefined;
	h.emit("session_start");
	await h.advance(900_000);
	assert.match(h.widget(), /Login required.*\/login openai-codex.*Community forecast/);
	h.emit("agent_settled");
	await flush();
	assert.deepEqual(h.stats.calls, [outlook, outlook]);
	h.ctx.modelRegistry.getProvider = () => undefined;
	h.account(); await h.advance(150);
	assert.match(h.widget(), /Unsupported endpoint/);
	assert.equal(h.stats.calls.length, 2);
	h.emit("session_shutdown");
});

test("no redundant repaint, no half values, and changed personal data is inspectable", async t => {
	let used = 32;
	const h = host(t, (url: string) => sample(url, used));
	quota(h.pi);
	h.emit("session_start");
	await flush();
	for (let width = 0; width < 160; width++) {
		const line = h.widget(width);
		assert.ok(visibleWidth(line) <= width);
		if (width >= 32) assert.match(line, /8%.*68%/);
	}
	await h.advance(300_000);
	assert.equal(h.stats.renders, 0);
	used = 90;
	h.ctx.model.provider = "other";
	await h.advance(60_000);
	h.emit("agent_settled"); await flush();
	assert.equal(h.stats.renders, 0);
	h.ctx.model.provider = "openai-codex";
	h.emit("agent_settled"); await flush();
	assert.equal(h.stats.renders, 1);
	assert.match(h.widget(), /10%/);
	const opened = h.command(); h.key("confirm");
	assert.match(h.dialog(), /Last read .*changed/);
	h.emit("session_shutdown"); await opened;
});

test("calendar wakes are local across DST transitions and not network deadlines", () => {
	const prev = process.env.TZ;
	try {
		for (const [zone, hours] of [["UTC", 24], ["America/New_York", 23], ["Asia/Shanghai", 24]] as const) {
			process.env.TZ = zone;
			const midnight = new Date(2030, 2, 10).getTime();
			const f = parseForecast({ teased_window: { target_at: "2030-03-14T03:00:00Z" } }, midnight);
			const wake = deadline({ quota: {}, forecast: { data: f } }, midnight);
			assert.equal(wake - midnight, hours * 3600_000);
		}
	} finally { if (prev === undefined) delete process.env.TZ; else process.env.TZ = prev; }
});
