import assert from "node:assert/strict";
import test from "node:test";
import { poll } from "../src/poll.ts";
import { loadForecast, loadQuota } from "../src/sources.ts";
import { host, flush } from "./host.mjs";
import { credential, now, registry, sample, usage, outlook } from "./fixtures.ts";

const policy = { minGap: 1000, interval: 5000, resets: (n: number) => [n] };
const fake = (r: unknown) => r as Parameters<typeof loadQuota>[0];

test("separate destinations and credential boundaries", async t => {
	const token = credential().access;
	const h = host(t, (url: string, init: RequestInit) => {
		assert.equal(init.redirect, "error");
		assert.equal(init.credentials, "omit");
		const headers = new Headers(init.headers);
		assert.equal(headers.has("X-Private"), false);
		if (url === usage) {
			assert.equal(headers.get("authorization"), `Bearer ${token}`);
			assert.equal(headers.get("chatgpt-account-id"), "synthetic");
		} else {
			assert.equal(url, outlook);
			assert.deepEqual([...headers.keys()], ["accept", "user-agent"]);
			assert.match(headers.get("user-agent")!, /github\.com\/EarthanLuo\/pi-gpt-quota/);
			assert.doesNotMatch(JSON.stringify(init), /synthetic|Bearer|not-forwarded/);
		}
		return sample(url);
	});
	const r = fake({ ...registry, getProviderAuth: async () => ({
		source: "OAuth", auth: { apiKey: token, headers: { "X-Private": "not-forwarded" } },
	}) });
	const signal = new AbortController().signal;
	assert.equal((await loadQuota(r, signal))[1].remaining, 68);
	assert.equal((await loadForecast(signal)).p24, 22);
	assert.deepEqual(h.stats.calls, [usage, outlook]);
});

test("promise score without a window; unsuitable credentials never request", async t => {
	const h = host(t, () => Response.json({
		official_signal: { signal_type: "promise", window: null }, probabilities: { commitment_floor_percent: 83 },
	}));
	const signal = new AbortController().signal;
	assert.equal((await loadForecast(signal)).commitmentScore, 83);
	for (const [key, source] of [["opaque", "OAuth"], [credential().access, "API key"], ["", "OAuth"]]) {
		const r = fake({ ...registry, getProviderAuth: async () => ({ source, auth: { apiKey: key } }) });
		await assert.rejects(loadQuota(r, signal), { code: "login" });
	}
	const proxy = fake({ ...registry, getProvider: () => ({ baseUrl: "https://example.org", auth: { oauth: {} } }) });
	await assert.rejects(loadQuota(proxy, signal), { code: "unsupported" });
	assert.deepEqual(h.stats.calls, [outlook]);
});

test("overlap joins, reset advances next poll and manual respects gap", async t => {
	const h = host(t);
	let calls = 0;
	const feed = poll(policy, async () => { calls++; return Date.now() + 2000; }, () => {});
	assert.equal(feed.refresh("startup"), "started");
	assert.equal(feed.refresh("manual"), "joined");
	await flush();
	assert.equal(feed.snapshot.data, now + 2000);
	assert.equal(feed.refresh("manual"), "cooldown");
	await h.advance(1999); feed.due(Date.now());
	assert.equal(calls, 1);
	await h.advance(1); feed.due(Date.now()); await flush();
	assert.equal(calls, 2);
	feed.stop();
});

test("Retry-After blocks manual and clears data; errors are redacted", async t => {
	let calls = 0;
	const h = host(t, () => {
		if (++calls === 1) return Response.json({ probabilities: { rounded_24h: 20 } });
		if (calls === 2) return new Response("private", { status: 429, headers: { "retry-after": "120" } });
		throw new Error("private detail");
	});
	const feed = poll({ minGap: 1000, interval: 300_000, resets: () => [] }, loadForecast, () => {});
	feed.refresh("startup"); await flush();
	assert.equal(feed.snapshot.data?.p24, 20);
	await h.advance(1000); feed.refresh("manual"); await flush();
	assert.equal(feed.snapshot.data, undefined);
	assert.equal(feed.snapshot.problem?.code, "rate");
	assert.equal(feed.snapshot.problem?.status, 429);
	await h.advance(119_999);
	assert.equal(feed.refresh("manual"), "cooldown");
	await h.advance(1);
	assert.equal(feed.refresh("manual"), "started"); await flush();
	assert.equal(feed.snapshot.problem?.code, "network");
	assert.doesNotMatch(JSON.stringify(feed.snapshot), /private/);
	assert.equal(calls, 3);
	feed.stop();
});

test("deadline includes delayed auth and prevents subsequent fetch", async t => {
	const h = host(t);
	const gate = Promise.withResolvers<unknown>();
	const r = fake({ ...registry, getProviderAuth: () => gate.promise });
	const feed = poll({ minGap: 1000, interval: 5000, resets: () => [] }, signal => loadQuota(r, signal), () => {});
	feed.refresh("startup"); await h.advance(10_000);
	assert.equal(feed.snapshot.problem?.code, "timeout");
	gate.resolve(await registry.getProviderAuth()); await flush();
	assert.equal(feed.snapshot.problem?.code, "timeout");
	assert.deepEqual(h.stats.calls, []);
	feed.stop();
});

test("independent latency, cancellation, late results and shutdown", async t => {
	const h = host(t);
	const waiting: Array<(value: number) => void> = [];
	let changes = 0;
	const quota = poll(policy, () => new Promise<number>(resolve => waiting.push(resolve)), () => changes++);
	const forecast = poll(policy, async () => now + 5000, () => {});
	quota.refresh("startup"); forecast.refresh("startup"); await flush();
	assert.equal(forecast.snapshot.data, now + 5000);
	assert.equal(quota.snapshot.loading, true);
	quota.reset();
	assert.equal(quota.snapshot.data, undefined);
	await h.advance(150); quota.due(Date.now());
	assert.equal(waiting.length, 2);
	waiting[1](now + 4000); await flush();
	waiting[0](123); await flush();
	assert.equal(quota.snapshot.data, now + 4000);
	assert.equal(forecast.snapshot.data, now + 5000);
	quota.reset(); await h.advance(1000); quota.due(Date.now());
	const before = changes;
	quota.stop(); waiting[2](999); await flush();
	assert.deepEqual(quota.snapshot, {});
	assert.equal(changes, before);
	assert.equal(quota.refresh("manual"), "skip");
	forecast.stop();
});

test("invalidation storms coalesce without postponing indefinitely", async t => {
	const h = host(t);
	let calls = 0;
	const feed = poll(policy, async () => { calls++; return Date.now() + 5000; }, () => {});
	feed.refresh("startup"); await flush();
	feed.reset();
	const at = feed.snapshot.next!.at;
	for (let i = 0; i < 10; i++) { await h.advance(10); feed.reset(); }
	assert.equal(feed.snapshot.next?.at, at);
	assert.equal(feed.refresh("manual"), "scheduled");
	await h.advance(50); feed.due(Date.now()); await flush();
	assert.equal(calls, 2);
	feed.reset();
	assert.equal(feed.snapshot.next!.at, now + 1150);
	for (let i = 0; i < 5; i++) { await h.advance(100); feed.reset(); }
	assert.equal(feed.snapshot.next?.at, now + 1150);
	feed.stop();
});
