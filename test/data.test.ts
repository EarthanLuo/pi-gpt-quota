import assert from "node:assert/strict";
import test from "node:test";
import { parseForecast } from "../src/data.ts";

const now = Date.UTC(2032, 1, 28);
const tomorrow = "2032-02-29T08:00:00+08:00";
const last = "2032-02-27T00:00:00Z";
const deadline = { target_kind: "deadline", target_at: tomorrow };
const promise = { signal_type: "promise", window: null };
function legacy(window: unknown, at = now) {
	return parseForecast({ official_signal: { window } }, at).when;
}

test("forecast dates must be real ISO dates with a timezone; epoch zero is valid", () => {
	assert.deepEqual(legacy(deadline), { kind: "deadline", at: Date.UTC(2032, 1, 29) });
	assert.deepEqual(legacy({ target_at: "2032-02-29T05:00-03:00" }), { kind: "target", at: Date.UTC(2032, 1, 29, 8) });
	assert.deepEqual(legacy({ target_kind: "deadline", end_at: tomorrow }), legacy(deadline));
	assert.deepEqual(legacy({ start_at: "1970-01-01T00:00:00Z", end_at: tomorrow }), {
		kind: "range", start: 0, at: Date.UTC(2032, 1, 29),
	});
	assert.deepEqual(legacy({ target_at: "1970-01-01T00:00:00Z" }, -1), { kind: "target", at: 0 });
	for (const target_at of [
		"2033-02-29T00:00:00Z", "2100-02-29T00:00:00Z", "2032-04-31T00:00:00Z", "2032-13-01T00:00:00Z",
		"2032-02-29T24:00:00Z", "2032-02-29T00:00:60Z", "2032-02-29T00:00:00+24:00",
		"2032-02-29T00:00:00+01:60", "2032-02-29T00:00:00", "2032-02-29T00:00:00ZZ",
	]) assert.equal(legacy({ target_at }), undefined, target_at);
	assert.equal(legacy({ end_at: tomorrow }), undefined);
	assert.equal(legacy({ start_at: tomorrow, end_at: tomorrow }), undefined);
});

test("stale, undated-after-reset and expired signals cannot revive a promise or another window", () => {
	const probabilities = { commitment_floor_percent: 80, rounded_24h: 0 };
	for (const display_signal of [
		promise,
		{ ...promise, at: "2032-02-30T00:00:00Z" },
		{ ...promise, at: last },
		{ ...promise, at: "2032-02-26T23:59:59Z" },
		{ ...promise, at: "2032-02-28T00:00:00Z", window: { target_at: new Date(now).toISOString(), start_at: last, end_at: tomorrow } },
		{ ...promise, at: "2032-02-28T00:00:00Z", window: { target_kind: "deadline", target_at: "invalid", end_at: tomorrow } },
	]) {
		assert.deepEqual(parseForecast({ reset_outlook: {
			display_signal, last_opportunity: { at: last }, probabilities,
		}, teased_window: deadline }, now), { p24: 0 });
	}
	assert.equal(parseForecast({ last_reset_at: last, official_signal: { window: deadline } }, now).when, undefined);
	assert.equal(parseForecast({ last_reset_at: last, teased_window: deadline }, now).when, undefined);
	assert.equal(legacy({ start_at: last, end_at: tomorrow }, Date.UTC(2032, 1, 29)), undefined);
});

test("signal presence, promise and score use the correct source", () => {
	const root = { official_signal: { window: deadline }, teased_window: deadline, probabilities: { commitment_floor_percent: 84 } };
	assert.deepEqual(parseForecast({ ...root, reset_outlook: { display_signal: null } }, now), {});
	assert.deepEqual(parseForecast({ ...root, reset_outlook: { display_signal: promise } }, now), { promise: true });
	assert.deepEqual(parseForecast({ ...root, reset_outlook: { display_signal: { signal_type: "tease" } } }, now), {});
	assert.deepEqual(parseForecast({ ...root, official_signal: { signal_type: "tease" } }, now), {});
	assert.deepEqual(parseForecast({ ...root, probabilities: undefined, reset_outlook: {
		probabilities: { commitment_floor_percent: 80, rounded_48h: 0 },
	} }, now), { when: legacy(deadline), p48: 0 });
	assert.deepEqual(parseForecast({ ...root, reset_outlook: {
		last_opportunity: { at: last },
		display_signal: { ...promise, at: "2032-02-28T00:00:00Z", window: deadline },
		probabilities: { commitment_floor_percent: 0 },
	} }, now), { when: legacy(deadline), promise: true, commitmentScore: 0 });
	assert.deepEqual(parseForecast(root, now), { when: legacy(deadline), commitmentScore: 84 });
	assert.deepEqual(parseForecast({ ...root, official_signal: null }, now), { when: legacy(deadline) });
});

test("timestamps stay attached to their content; a newer envelope cannot freshen old data", () => {
	const source = { official_signal: { window: deadline }, updated_at: "1970-01-01T00:00:00Z" };
	assert.deepEqual(parseForecast(source, now), { when: legacy(deadline), updatedAt: 0 });
	assert.deepEqual(parseForecast({ ...source, reset_outlook: { updated_at: tomorrow } }, now), {
		when: legacy(deadline), updatedAt: 0,
	});
	const mixed = parseForecast({ ...source, reset_outlook: { probabilities: { rounded_24h: 19 }, updated_at: "bad" } }, now);
	assert.deepEqual(mixed, { when: legacy(deadline), updatedAt: 0, invalidUpdate: true, p24: 19 });
	assert.equal(parseForecast({ ...source, updated_at: "2032-02-30T00:00:00Z" }, now).invalidUpdate, true);
});

test("future or unverifiable signal dates keep only independent odds", () => {
	for (const [at, previous] of [[tomorrow, last], [last, "bad"], ["bad", undefined]]) {
		const payload = { reset_outlook: { display_signal: { ...promise, at }, last_opportunity: { at: previous },
			probabilities: { rounded_24h: 0, commitment_floor_percent: 85 } } };
		assert.deepEqual(parseForecast(payload, now), { p24: 0 });
	}
});

test("malformed or irrelevant payloads do not become forecast evidence", () => {
	for (const value of [null, [], "text", { time_window: { start_hour: 4 }, pace: { days: 6 } },
		{ probabilities: { rounded_24h: "0", rounded_48h: -1, commitment_floor_percent: 101 } }]) {
		assert.deepEqual(parseForecast(value, now), {});
	}
});
