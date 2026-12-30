import assert from "node:assert/strict";
import test from "node:test";
import { loadForecast, SourceError } from "../src/sources.ts";

import { now, outlook, sample } from "./fixtures.ts";

const signal = () => new AbortController().signal;

test("only the fixed anonymous GET can leave the forecast boundary", async t => {
	const callerSignal = signal();
	const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
		assert.equal(url, outlook);
		assert.deepEqual(Object.keys(init).sort(), ["credentials", "headers", "method", "redirect", "signal"]);
		assert.equal(init.method, "GET");
		assert.equal(init.credentials, "omit");
		assert.equal(init.redirect, "error");
		assert.equal(init.signal, callerSignal);
		const headers = new Headers(init.headers);
		assert.deepEqual([...headers], [["accept", "application/json"],
			["user-agent", "pi-gpt-quota/0.3.0 (+https://github.com/EarthanLuo/pi-gpt-quota)"]]);
		return sample(url);
	});
	t.mock.method(Date, "now", () => now);
	assert.equal((await loadForecast(callerSignal)).p24, 22);
	assert.equal(fetch.mock.callCount(), 1);
});

test("an already aborted, child, or offline caller cannot dispatch", async t => {
	const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected request"));
	const controller = new AbortController();
	controller.abort(new DOMException("private reason", "TimeoutError"));
	await assert.rejects(loadForecast(controller.signal), { code: "timeout", message: "timeout" });
	for (const name of ["PI_OFFLINE", "PI_SUBAGENT_CHILD"]) {
		process.env[name] = "1";
		try { await assert.rejects(loadForecast(signal()), { code: "offline" }); }
		finally { delete process.env[name]; }
	}
	assert.equal(fetch.mock.callCount(), 0);
});

test("transport normalizes source timestamps but does not apply cache freshness", async t => {
	t.mock.method(Date, "now", () => now);
	for (const offset of [-86_400_000, 86_400_000]) {
		const updatedAt = now + offset;
		const stub = t.mock.method(globalThis, "fetch", async () => Response.json({
			updated_at: new Date(updatedAt).toISOString(), official_signal: { signal_type: "promise" },
			probabilities: { commitment_floor_percent: 83 },
		}));
		const result = await loadForecast(signal());
		assert.equal(result.updatedAt, updatedAt);
		assert.equal(result.promise, true);
		assert.equal(result.commitmentScore, 83);
		assert.equal(!!result.invalidUpdate, offset > 0);
		stub.mock.restore();
	}
});

test("HTTP failures expose only normalized codes, status, and safe retry deadlines", async t => {
	const now = Date.UTC(2026, 0, 1);
	t.mock.method(Date, "now", () => now);
	const oldDate = "Wednesday, 06-Nov-75 08:49:37 GMT";
	const cases = [
		{ status: 401, code: "http" },
		{ status: 403, code: "http" },
		{ status: 302, code: "http" },
		{ status: 429, header: "15", code: "rate", retryAt: now + 15_000 },
		{ status: 503, header: new Date(now + 36_000_000).toUTCString(), code: "service", retryAt: now + 36_000_000 },
		{ status: 503, header: oldDate, code: "service", retryAt: Date.UTC(2075, 10, 6, 8, 49, 37) },
		{ status: 429, header: "9".repeat(400), code: "rate", retryAt: Infinity },
		{ status: 429, header: "-5", code: "rate" },
	];
	for (const { status, code, header, retryAt = 0 } of cases) {
		const stub = t.mock.method(globalThis, "fetch", async () => new Response("private response", {
			status, headers: header ? { "Retry-After": header } : undefined,
		}));
		const request = loadForecast(signal());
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
		[new Uint8Array([255]), "invalid"],
	] as const;
	for (const [body, code] of bodies) {
		const stub = t.mock.method(globalThis, "fetch", async () => new Response(body));
		await assert.rejects(loadForecast(signal()), { code, message: code });
		stub.mock.restore();
	}
});

test("redirected responses are cancelled and never parsed", async t => {
	let cancelled = false;
	const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
	Object.defineProperty(response, "redirected", { value: true });
	t.mock.method(globalThis, "fetch", async () => response);
	await assert.rejects(loadForecast(signal()), { code: "invalid" });
	assert.equal(cancelled, true);
});
