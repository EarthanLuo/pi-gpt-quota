import assert from "node:assert/strict";
import test from "node:test";
import { poll } from "../src/poll.ts";
import { loadForecast, loadQuota, LOGIN, SourceError } from "../src/sources.ts";

const baseUrl = "https://chatgpt.com/backend-api";
const payload = Buffer.from(JSON.stringify({
	iss: "https://auth.openai.com", "https://api.openai.com/auth": { chatgpt_account_id: "test-123" },
})).toString("base64url");
const token = `test.${payload}.dummy`;
function registry(key = token, source = "OAuth", origin = baseUrl) {
	return {
		getProvider(id: string) { assert.equal(id, "openai-codex"); return { baseUrl: origin }; },
		async getProviderAuth(id: string) {
			assert.equal(id, "openai-codex");
			return { source, auth: { apiKey: key, headers: { "X-Private": "not-forwarded" } } };
		},
	} as unknown as Parameters<typeof loadQuota>[0];
}

test("separate destinations: only official usage gets account headers, neither follows redirects", async t => {
	const calls: string[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		calls.push(url);
		assert.equal(init.redirect, "error");
		assert.equal(init.credentials, "omit");
		const headers = new Headers(init.headers);
		assert.equal(headers.has("X-Private"), false);
		if (url === baseUrl + "/wham/usage") {
			assert.equal(headers.get("authorization"), `Bearer ${token}`);
			assert.equal(headers.get("chatgpt-account-id"), "test-123");
			return Response.json({ rate_limit: { primary_window: { limit_window_seconds: 604800, used_percent: 30 } } });
		}
		assert.equal(url, "https://codex-reset.com/api/forecast");
		assert.deepEqual([...headers.keys()], ["accept", "user-agent"]);
		assert.match(headers.get("user-agent") ?? "", /github\.com\/EarthanLuo\/pi-gpt-quota/);
		assert.doesNotMatch(JSON.stringify(init), /test-123|Bearer|not-forwarded/);
		return Response.json({ probabilities: { rounded_24h: 10 } });
	});
	const signal = new AbortController().signal;
	assert.equal((await loadQuota(registry(), signal))[0].remaining, 70);
	assert.equal((await loadForecast(signal)).p24, 10);
	assert.equal(calls.length, 2);
});

test("a scored promise is usable even without a time window or model odds", async t => {
	t.mock.method(globalThis, "fetch", async () => Response.json({
		official_signal: { signal_type: "promise", window: null },
		probabilities: { commitment_floor_percent: 83 },
	}));
	const forecast = await loadForecast(new AbortController().signal);
	assert.equal(forecast.commitmentScore, 83);
});

test("no request for API keys, unrecognized tokens or proxy providers", async t => {
	const request = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
	const signal = new AbortController().signal;
	for (const r of [registry("opaque"), registry(token, "API key"), registry("")]) {
		await assert.rejects(loadQuota(r, signal), { message: LOGIN });
	}
	await assert.rejects(loadQuota(registry(token, "OAuth", "https://example.org"), signal), SourceError);
	assert.equal(request.mock.callCount(), 0);
});

test("overlapping updates join one request, then a future reset brings the next poll forward", async t => {
	let now = 10_000;
	t.mock.method(Date, "now", () => now);
	let changes = 0;
	const feed = poll({ load: async () => now + 2000, minGap: 1000, interval: 5000, expires: at => [at] },
		new AbortController().signal, () => { changes++; });
	const pending = feed.refresh();
	assert.equal(feed.refresh(true), pending);
	await pending;
	assert.equal(feed.snapshot.data, 12_000);
	assert.equal(feed.refresh(true), undefined);
	now += 1500;
	assert.equal(feed.refresh(), undefined);
	now += 500;
	await feed.refresh();
	assert.equal(changes, 2);
});

test("honor Retry-After even on manual refresh; redact errors and clear old data", async t => {
	let now = 1_000_000;
	t.mock.method(Date, "now", () => now);
	let calls = 0;
	t.mock.method(globalThis, "fetch", async () => {
		calls++;
		if (calls === 1) return Response.json({ probabilities: { rounded_24h: 20 } });
		if (calls === 2) return new Response("private", { status: 429, headers: { "retry-after": "120" } });
		throw new Error("private detail");
	});
	const feed = poll({ load: loadForecast, minGap: 60_000, interval: 300_000, expires: () => [] },
		new AbortController().signal, () => {});
	await feed.refresh();
	assert.equal(feed.snapshot.data?.p24, 20);
	now += 60_000;
	await feed.refresh(true);
	assert.deepEqual(feed.snapshot, { error: "HTTP 429" });
	now += 119_999;
	await feed.refresh(true);
	assert.equal(calls, 2);
	now++;
	await feed.refresh(true);
	assert.deepEqual(feed.snapshot, { error: "连接失败" });
});

test("shutdown cancels delivery and blocks all future work", async () => {
	const controller = new AbortController();
	const feed = poll({ load: async () => 42, minGap: 1, interval: 10, expires: () => [] },
		controller.signal, () => assert.fail("updated a retired UI"));
	const reading = feed.refresh();
	controller.abort();
	await reading;
	assert.deepEqual(feed.snapshot, {});
	assert.equal(feed.refresh(true), undefined);
});

test("account change clears quota and ignores late responses without touching forecast", async () => {
	const controller = new AbortController();
	let account = "old";
	const waiting: Array<(value: string) => void> = [];
	let changes = 0;
	const quota = poll({ load: () => new Promise<string>(resolve => waiting.push(resolve)),
		minGap: 60_000, interval: 300_000, expires: () => [] }, controller.signal, () => { changes++; });
	let forecastCalls = 0;
	const forecast = poll({ load: async () => ++forecastCalls, minGap: 60_000,
		interval: 300_000, expires: () => [] }, controller.signal, () => {});
	await forecast.refresh();
	const first = quota.refresh();
	waiting.shift()!(account);
	await first;
	assert.equal(quota.snapshot.data, "old");
	const old = quota.reset();
	assert.deepEqual(quota.snapshot, {});
	account = "new";
	const current = quota.reset();
	waiting.pop()!(account);
	await current;
	waiting.shift()!("old");
	await old;
	assert.equal(quota.snapshot.data, "new");
	assert.equal(forecast.snapshot.data, 1);
	assert.equal(forecastCalls, 1);
	assert.equal(changes, 4);
	controller.abort();
	assert.equal(quota.reset(), undefined);
});
