import assert from "node:assert/strict";
import test from "node:test";
import { community, decide, expired, failure, invalidate, success, type Snapshot } from "../src/policy.ts";
import { now } from "./fixtures.ts";

const policy = { interval: 300_000, minGap: 15_000, resets: (n: number) => [n] };
const initial = { attempt: { at: now, reason: "startup" as const } };

test("success schedules reset, staleness and overdue backoff at boundaries", () => {
	const s = success(initial, policy, now + 20_000, now);
	assert.deepEqual(s.next, { at: now + 20_000, reason: "reset" });
	assert.equal(expired(s, now + 599_999), false);
	assert.equal(expired(s, now + 600_000), true);
	assert.equal(expired(s, now - 1), true);
	const overdue = success(s, policy, now + 20_000, now + 20_000);
	assert.deepEqual(overdue.next, { at: now + 80_000, reason: "retry" });
	const again = success(overdue, policy, now + 20_000, now + 80_000);
	assert.deepEqual(again.next, { at: now + 200_000, reason: "retry" });
	assert.equal(success(again, policy, now + 900_000, now + 200_000).failures, 0);
});

test("source expiry and future source timestamps affect freshness", () => {
	const s = success({}, community, { updatedAt: now - 110 * 60_000 }, now);
	assert.equal(s.staleAt, now + 10 * 60_000);
	assert.deepEqual(s.next, { at: now + 10 * 60_000, reason: "reset" });
	assert.equal(expired(s, s.staleAt! - 1), false);
	assert.equal(expired(s, s.staleAt!), true);
	assert.equal(expired(success({}, community, { updatedAt: now + 301_000 }, now), now), true);
});

test("manual, automatic, settled and account eligibility are reproducible on copies", () => {
	const s = success(initial, policy, now + 400_000, now);
	const copy = structuredClone(s);
	assert.equal(decide(s, policy, now + 14_999, "manual"), "cooldown");
	assert.equal(decide(s, policy, now + 15_000, "manual"), "started");
	assert.equal(decide(s, policy, now + 299_999, "periodic"), "skip");
	assert.equal(decide(s, policy, now + 300_000, "periodic"), "started");
	assert.equal(decide(s, policy, now + 59_999, "settled"), "skip");
	assert.equal(decide(s, policy, now + 60_000, "settled"), "started");
	assert.equal(decide({ ...s, loading: true }, policy, now + 300_000, "manual"), "joined");
	const account = invalidate(s, now);
	assert.equal(decide(account, policy, now + 149, "manual"), "scheduled");
	assert.equal(decide(account, policy, now + 150, "account"), "started");
	assert.deepEqual(s, copy);
});

test("repeated invalidations gradually restore the normal minimum gap", () => {
	let s: Snapshot<number> = invalidate(initial, now);
	for (const delay of [1000, 2000, 4000, 8000, 15_000, 15_000]) {
		const at = s.next!.at;
		const loaded = success({ ...s, attempt: { reason: "account", at } }, policy, at + 60_000, at);
		s = invalidate(loaded, at + 10);
		assert.equal(s.next?.at, at + delay);
		assert.equal(s.data, undefined);
	}
});

test("failure backoff, pause and retry-after constraints", () => {
	let s = failure<number>({}, policy, { code: "network" }, now);
	assert.equal(s.next?.at, now + 60_000);
	s = failure(s, policy, { code: "network" }, now + 60_000);
	assert.equal(s.next?.at, now + 180_000);
	s = failure(s, policy, { code: "rate", retryAt: now + 900_000, status: 429 }, now + 180_000);
	assert.equal(s.blockedUntil, now + 900_000);
	assert.equal(s.next?.at, now + 900_000);
	assert.equal(decide(s, policy, now + 899_999, "manual"), "cooldown");
	assert.equal(decide(s, policy, now + 900_000, "manual"), "started");
	assert.equal(failure(s, policy, { code: "login" }, now + 900_000).next, undefined);
});
