import assert from "node:assert/strict";
import test from "node:test";
import { loadForecast, loadQuota, SourceError } from "../src/sources.ts";

const baseUrl = "https://chatgpt.com/backend-api";
const issuer = "https://auth.openai.com";
function token(iss = issuer, id = "fixture-123") {
	const payload = { iss, "https://api.openai.com/auth": { chatgpt_account_id: id } };
	return `test.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.dummy`;
}

type Registry = Parameters<typeof loadQuota>[0];
function fixture(options: {
	registered?: readonly string[]; oauth?: boolean; source?: string; resolvedBase?: string;
	apiKey?: string; resolve?: () => void;
} = {}) {
	let resolutions = 0;
	const registry = {
		getRegisteredProviderIds: () => options.registered ?? [],
		getProvider: () => ({ baseUrl, auth: { oauth: options.oauth ?? true } }),
		getProviderAuthStatus: () => ({ source: options.source }),
		async getProviderAuth() {
			resolutions++;
			options.resolve?.();
			return { source: "OAuth", auth: { apiKey: options.apiKey ?? token(), baseUrl: options.resolvedBase } };
		},
	} as unknown as Registry;
	return { registry, resolutions: () => resolutions };
}

const signal = () => new AbortController().signal;

test("rejects a shadowed provider, missing OAuth, and nonstored auth before resolution", async t => {
	const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected request"));
	for (const [options, code] of [
		[{ registered: ["openai-codex"] }, "unsupported"],
		[{ oauth: false }, "unsupported"],
		[{ source: "env" }, "login"],
	] as const) {
		const candidate = fixture(options);
		await assert.rejects(loadQuota(candidate.registry, signal()), { code });
		assert.equal(candidate.resolutions(), 0);
	}
	assert.equal(fetch.mock.callCount(), 0);
});

test("blocks transport after a late override, an untrusted resolved base, bad claims, or abort", async t => {
	const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected request"));
	const registered: string[] = [];
	const late = fixture({ registered, resolve: () => { registered.push("openai-codex"); } });
	await assert.rejects(loadQuota(late.registry, signal()), { code: "unsupported" });
	await assert.rejects(loadQuota(fixture({ resolvedBase: `${baseUrl}/` }).registry, signal()), { code: "unsupported" });
	for (const apiKey of [token("https://example.test"), token(issuer, "fixture\n123")]) {
		await assert.rejects(loadQuota(fixture({ apiKey }).registry, signal()), { code: "login" });
	}

	const controller = new AbortController();
	const timed = fixture({ resolve: () => controller.abort(new DOMException("private reason", "TimeoutError")) });
	await assert.rejects(loadQuota(timed.registry, controller.signal), { code: "timeout", message: "timeout" });
	await assert.rejects(loadQuota(timed.registry, controller.signal), { code: "timeout" });
	assert.equal(timed.resolutions(), 1);
	await assert.rejects(loadForecast(controller.signal), { code: "timeout" });
	assert.equal(fetch.mock.callCount(), 0);
});

test("undefined status can resolve OAuth; a source timestamp is returned without a freshness policy", async t => {
	const start = Date.UTC(2026, 0, 1);
	let now = start;
	let updatedAt = start;
	const callerSignal = signal();
	t.mock.method(Date, "now", () => now);
	t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		assert.equal(init.signal, callerSignal);
		if (url === `${baseUrl}/wham/usage`) {
			now += 1000;
			return Response.json({ rate_limit: { primary_window: { limit_window_seconds: 300, used_percent: 25, reset_after_seconds: 2 } } });
		}
		assert.equal(url, "https://codex-reset.com/api/forecast");
		assert.match(new Headers(init.headers).get("user-agent") ?? "", /^pi-gpt-quota\/0\.2\.0\b/);
		return Response.json({ updated_at: new Date(updatedAt).toISOString(), official_signal: { signal_type: "promise" } });
	});
	const [quota] = await loadQuota(fixture().registry, callerSignal);
	assert.equal(quota.resetAt, start + 3000);
	for (const offset of [-86_400_000, 86_400_000]) {
		updatedAt = now + offset;
		const result = await loadForecast(callerSignal);
		assert.equal(result.updatedAt, updatedAt);
		assert.equal(result.promise, true);
		assert.equal(!!result.invalidUpdate, offset > 0);
	}
});

test("HTTP failures expose only normalized codes, status, and safe retry deadlines", async t => {
	const now = Date.UTC(2026, 0, 1);
	t.mock.method(Date, "now", () => now);
	const oldDate = "Wednesday, 06-Nov-75 08:49:37 GMT";
	const cases = [
		{ status: 401, official: true, code: "login" },
		{ status: 403, official: true, code: "login" },
		{ status: 403, code: "http" },
		{ status: 302, code: "http" },
		{ status: 429, header: "15", code: "rate", retryAt: now + 15_000 },
		{ status: 503, header: new Date(now + 36_000_000).toUTCString(), code: "service", retryAt: now + 36_000_000 },
		{ status: 503, header: oldDate, code: "service", retryAt: Date.UTC(2075, 10, 6, 8, 49, 37) },
		{ status: 429, header: "9".repeat(400), code: "rate", retryAt: Infinity },
		{ status: 429, header: "-5", code: "rate" },
	];
	for (const { status, official, code, header, retryAt = 0 } of cases) {
		const stub = t.mock.method(globalThis, "fetch", async () => new Response("private response", {
			status, headers: header ? { "Retry-After": header } : undefined,
		}));
		const request = official ? loadQuota(fixture({ source: "stored" }).registry, signal()) : loadForecast(signal());
		await assert.rejects(request, (err: unknown) => {
			assert.ok(err instanceof SourceError);
			assert.deepEqual([err.code, err.status, err.retryAt, err.message, err.cause], [code, status, retryAt, code, undefined]);
			return true;
		});
		assert.equal(stub.mock.callCount(), 1);
		stub.mock.restore();
	}
});

test("cancels oversized bodies, even when the streamed size exceeds a small declared length", async t => {
	for (const length of ["1048576", "1", undefined]) {
		let cancelled = 0;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(150 * 1024));
				controller.enqueue(new Uint8Array(150 * 1024));
			},
			cancel() { cancelled++; },
		});
		const stub = t.mock.method(globalThis, "fetch", async () => new Response(stream, {
			headers: length === undefined ? undefined : { "Content-Length": length },
		}));
		await assert.rejects(loadForecast(signal()), { code: "invalid" });
		assert.equal(cancelled, 1);
		stub.mock.restore();
	}
});

test("distinguishes stream failure, invalid JSON and a valid but empty payload", async t => {
	const bodies = [
		[new ReadableStream<Uint8Array>({ pull() { throw new Error("private stream failure"); } }), "network"],
		["private non-JSON response", "invalid"],
		["{}", "empty"],
	] as const;
	for (const [body, code] of bodies) {
		const stub = t.mock.method(globalThis, "fetch", async () => new Response(body));
		await assert.rejects(loadForecast(signal()), { code, message: code });
		stub.mock.restore();
	}
});
