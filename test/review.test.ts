import assert from "node:assert/strict";
import test from "node:test";
import { host, flush } from "./host.mjs";
import { credential, now, outlook, sample, usage } from "./fixtures.ts";
import { decide, personal, success } from "../src/policy.ts";
import { detailRows, statusLines } from "../src/view.ts";

const { default: quota } = await import("../index.ts");

test("silent credential replacement during HTTP rejects the result even without a companion", async t => {
	const gate = Promise.withResolvers<Response>();
	const h = host(t, (url: string) => url === usage ? gate.promise : sample(url));
	quota(h.pi);
	h.emit("session_start"); await flush();
	h.ctx.modelRegistry.getProviderAuth = async () => ({ source: "OAuth", auth: { apiKey: credential("replacement").access } });
	gate.resolve(sample(usage)); await flush();
	assert.match(h.widget(), /Account changed/);
	assert.doesNotMatch(h.widget(), /68%/);
	h.emit("session_shutdown");
});

test("a newly observed token removes the old cached numbers before the next HTTP completes", async t => {
	let count = 0;
	const h = host(t, (url: string) => url === usage && ++count === 2 ? new Promise(() => {}) : sample(url));
	quota(h.pi);
	h.emit("session_start"); await h.advance(60_000);
	assert.match(h.widget(), /68%/);
	h.ctx.modelRegistry.getProviderAuth = async () => ({ source: "OAuth", auth: { apiKey: credential("another").access } });
	h.emit("agent_settled"); await flush();
	assert.doesNotMatch(h.widget(), /68%/);
	assert.match(h.widget(), /Loading/);
	h.emit("session_shutdown");
});

test("hung host auth is serialized, never reused; old results cannot dispatch requests", async t => {
	const gate = Promise.withResolvers<unknown>();
	let resolutions = 0;
	const h = host(t);
	const resolve = h.ctx.modelRegistry.getProviderAuth;
	h.ctx.modelRegistry.getProviderAuth = async () => ++resolutions === 1 ? gate.promise : resolve();
	quota(h.pi);
	h.emit("session_start");
	for (let i = 0; i < 5; i++) { h.account(); await h.advance(1500); }
	assert.equal(resolutions, 1);
	assert.deepEqual(h.stats.calls, [outlook]);
	gate.resolve(await resolve()); await h.advance(15_000);
	assert.equal(resolutions, 3); // cancelled, actual, publication check
	assert.deepEqual(h.stats.calls, [outlook, usage]);
	assert.match(h.widget(), /68%/);
	h.emit("session_shutdown");
});

test("offline transition cancels a stalled stream and prevents every further query", async t => {
	let cancelled = false;
	const h = host(t, (url: string) => url === outlook ? new Response(new ReadableStream({
		cancel() { cancelled = true; },
	})) : sample(url));
	quota(h.pi);
	h.emit("session_start"); await flush();
	assert.match(h.widget(), /68%.+Loading/);
	process.env.PI_OFFLINE = "true";
	try {
		h.emit("agent_settled"); h.account();
		await h.advance(3600_000);
		assert.equal(h.timers.size, 0);
		assert.ok(cancelled);
		assert.equal(h.stats.calls.length, 2);
		assert.match(h.widget(), /offline/i);
	} finally { delete process.env.PI_OFFLINE; h.emit("session_shutdown"); }
});

test("a wall clock rollback cannot freeze refresh; monotonic gaps and backoff still hold", async t => {
	const h = host(t);
	quota(h.pi);
	h.emit("session_start"); h.jump(-3600_000); await flush();
	const opened = h.command();
	h.key("down", "down", "confirm", "confirm");
	assert.match(h.dialog(), /cooling down/);
	await h.advance(15_000);
	h.key("confirm"); await flush();
	assert.equal(h.stats.calls.length, 3);
	h.jump(-3600_000);
	await h.advance(300_000);
	assert.equal(h.stats.calls.length, 4);
	h.emit("session_shutdown"); await opened;
});

test("wall correction keeps HTTP-date absolute and relative cooldown monotonic", async t => {
	const until = new Date(now + 3660_000).toUTCString();
	let count = 0;
	const h = host(t, (url: string) => url === usage && ++count === 1 ?
		new Response(null, { status: 429, headers: { "retry-after": until } }) : sample(url));
	quota(h.pi);
	h.emit("session_start"); await flush();
	h.jump(3600_000);
	h.emit("agent_settled");
	await h.advance(59_999);
	assert.equal(count, 1);
	await h.advance(1);
	assert.equal(count, 2);
	h.emit("session_shutdown");
});

test("native sign-in resumes a paused source on Codex settle without polling auth", async t => {
	const h = host(t);
	let signedIn = false;
	const resolve = h.ctx.modelRegistry.getProviderAuth;
	h.ctx.modelRegistry.getProviderAuthStatus = () => signedIn ? { source: "stored", configured: true } : { configured: false };
	h.ctx.modelRegistry.getProviderAuth = async () => signedIn ? resolve() : undefined;
	quota(h.pi);
	h.emit("session_start"); await h.advance(120_000);
	assert.deepEqual(h.stats.calls, [outlook]);
	signedIn = true;
	h.emit("agent_settled"); await h.advance(150);
	assert.deepEqual(h.stats.calls, [outlook, usage]);
	assert.match(h.widget(), /68%/);
	h.emit("session_shutdown");
});

test("UI failures do not strand listeners or turn a successful query into a rejection", async t => {
	const h = host(t);
	quota(h.pi);
	const register = h.pi.events.on;
	h.pi.events.on = () => { throw new Error("private details"); };
	assert.throws(() => h.emit("session_start"), { message: "Unable to start the GPT quota widget." });
	assert.equal(h.widget(), undefined);
	assert.equal(h.timers.size + h.stats.calls.length, 0);
	h.pi.events.on = register;
	h.tui.requestRender = () => { throw new Error("stale UI"); };
	h.emit("session_start"); h.widget(); await flush();
	assert.match(h.widget(), /68%/);
	h.emit("session_shutdown");
	assert.equal(h.timers.size + h.listeners.size, 0);
});

test("invisible refresh options cannot be activated; a tiny screen still permits Esc", async t => {
	const h = host(t);
	quota(h.pi);
	h.emit("session_start"); await h.advance(70_000);
	const opened = h.command();
	h.key("down", "down", "confirm");
	assert.match(h.dialog(16), /Esc Back/);
	assert.ok(h.dialog(1).length <= 1);
	h.key("confirm", "cancel", "cancel"); await opened;
	assert.equal(h.stats.calls.length, 2);
	h.emit("session_shutdown");
});

test("elapsed quota retries ignore settle events; fresh independent forecast odds survive a deadline", () => {
	const quota = success({ attempt: { reason: "retry", at: now }, failures: 2 }, personal,
		[{ slot: "primary", seconds: 18000, remaining: 5, resetAt: now }], now);
	assert.equal(decide(quota, personal, now + 60_000, "settled"), "skip");
	const fourth = success(quota, personal, quota.data!, now);
	assert.equal(fourth.next?.reason, "periodic");
	assert.equal(decide(fourth, personal, now + 60_000, "settled"), "skip");
	const forecast = { data: { when: { kind: "deadline" as const, at: now }, p24: 0, p48: 20, commitmentScore: 90 } };
	const state = { quota, forecast };
	const line = statusLines(state, now, { fg: (_, text) => text }, text => text)[0];
	for (const view of [line, detailRows(state, "forecast", now).join("\n")]) {
		assert.match(view, /24h 0% \/ 48h 20%/);
		assert.doesNotMatch(view, /90\/100|Forecast deadline/);
	}
});
