import assert from "node:assert/strict";
import test from "node:test";
import { poll } from "../src/poll.ts";
import { host, flush } from "./host.mjs";
import { now, outlook, sample } from "./fixtures.ts";

const { default: quota } = await import("../index.ts");

test("manual bursts join the due forecast refresh; ending the window hides its score but not odds", async t => {
	const gate = Promise.withResolvers<Response>();
	let calls = 0;
	const h = host(t, () => ++calls === 1 ? Response.json({
		updated_at: new Date(now).toISOString(),
		official_signal: { window: { target_kind: "deadline", target_at: new Date(now + 60_000).toISOString() } },
		probabilities: { commitment_floor_percent: 84, rounded_24h: 0 },
	}) : gate.promise);
	quota(h.pi);
	h.emit("session_start");
	await h.advance(59_999);
	assert.match(h.widget(), /84\/100/);
	assert.equal(calls, 1);
	await h.advance(1);
	const opened = h.command(); h.key("down", "confirm");
	for (let i = 0; i < 100; i++) h.key("confirm");
	assert.match(h.dialog(), /already running/);
	assert.match(h.widget(), /model 24h 0%/);
	assert.doesNotMatch(h.widget(), /84\/100/);
	assert.equal(calls, 2);
	h.key("cancel", "cancel"); await opened;
	gate.resolve(sample(outlook)); await flush();
	assert.match(h.widget(), /84\/100/);
	h.emit("session_shutdown");
});

test("Retry-After blocks manual and automatic refresh, survives a switch and exposes no body", async t => {
	let calls = 0;
	const h = host(t, () => {
		if (++calls === 1) return sample();
		if (calls === 2) return new Response("private fixture body", { status: 429, headers: { "retry-after": "120" } });
		return sample();
	});
	quota(h.pi); h.emit("session_start"); await h.advance(60_000);
	const opened = h.command(); h.key("down", "confirm", "confirm");
	await flush();
	assert.match(h.widget(), /Rate limited/);
	assert.doesNotMatch(h.widget(), /84\/100/);
	h.switchAccount("B");
	await h.advance(119_999);
	h.key("confirm");
	assert.match(h.dialog(), /cooling down/);
	h.key("cancel", "up", "confirm");
	assert.match(h.dialog(), /HTTP 429/);
	assert.match(h.dialog(), /Manual retry after/);
	assert.doesNotMatch(h.dialog(), /private fixture body|84\/100/);
	assert.equal(calls, 2);
	await h.advance(1);
	assert.equal(calls, 3);
	assert.match(h.widget(), /84\/100/);
	h.emit("session_shutdown"); await opened;
});

test("watchdog covers both delayed headers and stalled body, and late results cannot publish", async t => {
	const gate = Promise.withResolvers<Response>();
	let cancelled = 0;
	const signals: AbortSignal[] = [];
	const h = host(t, (_: string, init: RequestInit) => {
		signals.push(init.signal!);
		return signals.length === 1 ? gate.promise : new Response(new ReadableStream({ cancel() { cancelled++; } }));
	});
	const feed = poll(() => {});
	feed.refresh("startup"); await h.advance(10_000);
	assert.equal(feed.snapshot.problem?.code, "timeout");
	assert.equal(signals[0].aborted, true);
	gate.resolve(sample()); await flush();
	assert.equal(feed.snapshot.data, undefined);
	assert.equal(feed.snapshot.problem?.code, "timeout");
	await h.advance(60_000); feed.due(Date.now());
	assert.equal(h.stats.calls.length, 2);
	await h.advance(10_000);
	assert.equal(feed.snapshot.problem?.code, "timeout");
	assert.equal(cancelled, 1);
	feed.stop();
	assert.deepEqual(feed.snapshot, {});
	assert.equal(h.timers.size, 0);
});

test("forecast source expiry hides old values even when the automatic refresh is held", async t => {
	const gate = Promise.withResolvers<Response>();
	let calls = 0;
	const h = host(t, () => ++calls === 1 ? Response.json({
		updated_at: new Date(now - 119 * 60_000).toISOString(), probabilities: { rounded_48h: 19 },
	}) : gate.promise);
	quota(h.pi); h.emit("session_start"); await h.advance(59_999);
	assert.match(h.widget(), /48h 19%/);
	await h.advance(1);
	assert.equal(calls, 2);
	assert.match(h.widget(), /Expired/);
	const opened = h.command(); h.key("confirm");
	assert.match(h.dialog(), /Expired/);
	assert.doesNotMatch(h.dialog(), /19%/);
	h.emit("session_shutdown"); await opened;
	gate.resolve(sample()); await flush();
	assert.equal(h.widget(), undefined);
});
