import assert from "node:assert/strict";
import test from "node:test";
import { decide, expired, failure, success, type Snapshot } from "../src/policy.ts";
import { now } from "./fixtures.ts";

const initial = { attempt: { at: now, reason: "startup" as const } };

test("forecast window end schedules a boundary, constrained by the floor", () => {
	const data = { when: { kind: "deadline" as const, at: now + 20_000 } };
	const s = success(initial, data, now);
	assert.deepEqual(s.next, { at: now + 60_000, reason: "boundary" });
	assert.equal(expired(s, now + 1799_999), false);
	assert.equal(expired(s, now + 1800_000), true);
	assert.equal(expired(s, now - 1), true);
	const overdue = success(s, data, now + 60_000);
	assert.deepEqual(overdue.next, { at: now + 120_000, reason: "retry" });
	const again = success(overdue, data, now + 120_000);
	assert.deepEqual(again.next, { at: now + 240_000, reason: "retry" });
	assert.equal(success(again, { p24: 0 }, now + 240_000).failures, 0);
});

test("source expiry and future or invalid update timestamps affect freshness", () => {
	const s = success({}, { updatedAt: now - 110 * 60_000 }, now);
	assert.equal(s.staleAt, now + 10 * 60_000);
	assert.deepEqual(s.next, { at: now + 10 * 60_000, reason: "boundary" });
	assert.equal(expired(s, s.staleAt! - 1), false);
	assert.equal(expired(s, s.staleAt!), true);
	for (const data of [{ updatedAt: now + 301_000 }, { invalidUpdate: true as const }]) {
		const state = success({}, data, now);
		assert.equal(expired(state, now), true);
		assert.equal(state.next?.at, now + 900_000);
	}
});

test("manual and automatic eligibility are reproducible on copies", () => {
	const s = success(initial, { p48: 0 }, now);
	const copy = structuredClone(s);
	assert.equal(decide(s, now + 59_999, "manual"), "cooldown");
	assert.equal(decide(s, now + 60_000, "manual"), "started");
	assert.equal(decide(s, now + 899_999, "periodic"), "skip");
	assert.equal(decide(s, now + 900_000, "periodic"), "started");
	assert.equal(decide({ ...s, loading: true }, now + 900_000, "manual"), "joined");
	assert.deepEqual(s, copy);
});

test("failure backoff is bounded, preemptible except for the floor and server constraints", () => {
	let s: Snapshot = success(initial, { p24: 9 }, now);
	let at = now;
	for (const delay of [1, 2, 4, 8, 15, 15]) {
		s = failure(s, { code: "network" }, at);
		assert.equal(s.data, undefined);
		assert.equal(s.next?.at, at + delay * 60_000);
		at = s.next!.at;
		assert.equal(decide(s, at - 1, "retry"), "skip");
		assert.equal(decide(s, at - 1, "manual"), delay === 1 ? "cooldown" : "started");
	}
	const rate = failure(s, { code: "rate", retryAt: at + 1800_000, status: 429 }, at);
	assert.equal(rate.next?.at, at + 1800_000);
	assert.equal(decide(rate, at + 1799_999, "manual"), "cooldown");
	assert.equal(decide(rate, at + 1800_000, "manual"), "started");
	assert.equal(failure(s, { code: "offline" }, at).next, undefined);
	assert.equal(failure(s, { code: "rate", retryAt: Infinity }, at).next, undefined);
});
