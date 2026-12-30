import assert from "node:assert/strict";
import test from "node:test";
import { parseForecast, parseQuota } from "../src/data.ts";
import { detailRows, status, statusLines } from "../src/view.ts";
import type { State } from "../src/monitor.ts";
import { community, success } from "../src/policy.ts";

function details(state: State, at: number) {
	return [...detailRows(state, "quota", at), ...detailRows(state, "forecast", at)].join("\n");
}

// Synthetic fixtures exercise a year boundary without recording a user's quota or schedule.
const now = new Date(2030, 11, 30, 12).getTime();
const tomorrow = new Date(2030, 11, 31, 6, 30);
const weekly = { limit_window_seconds: 604800, used_percent: 32, reset_at: new Date(2031, 0, 4, 9, 15).getTime() / 1000 };
const deadline = { target_kind: "deadline", target_at: tomorrow.toISOString() };
const probabilities = { rounded_24h: 22, rounded_48h: 39 };
const quota = { data: parseQuota({ rate_limit: { primary_window: weekly } }, now) };
function render(state: State, at = now) {
	return statusLines(state, at, { fg: (_, text) => text }, text => text);
}

test("weekly-only plan, local clock and a dated deadline on a separate segment", () => {
	const data = parseForecast({ reset_outlook: {
		probabilities: { ...probabilities, commitment_floor_percent: 84 }, display_signal: { window: deadline },
	} }, now);
	const state = { quota, forecast: { data } };
	assert.equal(render(state)[0], "GPT  week left 68% ↻ 01/04 09:15  ·  Community forecast by tomorrow 06:30 signal 84/100 codex-reset.com");
	assert.match(render(state)[1], /Forecast by tmrw 06:30 signal 84\/100 codex-reset\.com$/);
	assert.match(details(state, now), /2031-01-04 09:15:00 UTC[+-]\d\d:\d\d \(reset\)/);
	assert.match(details(state, now), /codex-reset\.com \(community, unofficial\)\nForecast deadline · 2030-12-31 06:30:00 .*\nCommitment score · 84\/100 \(signal strength, not a probability\)\nModel probability · 24h 22% \/ 48h 39%/);
	assert.equal(render(state).at(-1), "GPT week 68%");
	assert.doesNotMatch(render(state, tomorrow.getTime())[0], /tomorrow|06:30|84\/100/);
});

test("an undated promise takes precedence over model odds without borrowing a teased deadline", () => {
	const data = parseForecast({
		probabilities: { commitment_floor_percent: 93 },
		teased_window: deadline,
		reset_outlook: {
			display_signal: { signal_type: "promise", window: null },
			probabilities: { commitment_floor_percent: 83, rounded_24h: 18, rounded_48h: 33 },
		},
	}, now);
	const state = { quota, forecast: { data } };
	assert.equal(data.when, undefined);
	for (const row of render(state).slice(0, 2)) assert.match(row, /promise signal 83\/100 codex-reset\.com$/);
	assert.match(details(state, now), /Promise signal · no specific time\nCommitment score · 83\/100.*\nModel probability · 24h 18% \/ 48h 33%/);
});

test("a stale, expired, missing or non-promise signal cannot become an undated commitment", () => {
	const promise = { signal_type: "promise", window: null };
	for (const display_signal of [
		{ ...promise, at: new Date(now - 1000).toISOString() },
		{ ...promise, window: { target_at: new Date(now).toISOString() } },
		{ signal_type: "tease", window: null }, null,
	]) {
		const data = parseForecast({ reset_outlook: {
			display_signal, last_opportunity: { at: new Date(now).toISOString() },
			probabilities: { ...probabilities, commitment_floor_percent: 83 },
		} }, now);
		assert.match(render({ quota, forecast: { data } })[0], /Community forecast model 24h 22% \/ 48h 39% codex-reset\.com$/);
	}
});

test("only a valid score for the announced time is shown, including zero", () => {
	function line(value: unknown) {
		const data = parseForecast({ official_signal: { window: deadline },
			probabilities: { ...probabilities, commitment_floor_percent: value } }, now);
		return render({ quota, forecast: { data } })[0];
	}
	assert.match(line(0), /by tomorrow 06:30 signal 0\/100 codex-reset\.com$/);
	for (const invalid of [undefined, null, "84", -1, 101]) assert.match(line(invalid), /by tomorrow 06:30 codex-reset\.com$/);
});

test("uses the real lengths and remaining values, with reset_after_seconds fallback", () => {
	const data = parseQuota({ rate_limit: { primary_window: weekly, secondary_window: {
		used_percent: 99.8, limit_window_seconds: 18000, reset_after_seconds: 3600,
	} } }, now);
	assert.equal(data[0].resetAt, now + 3600_000);
	const state: State = { quota: { data }, forecast: { problem: { code: "network" } } };
	assert.match(render(state)[0], /5h left <1% ↻ ~13:00.+week left 68%.+Forecast: Connection failed/);
	const expired = render(state, now + 3600_000)[0];
	assert.match(expired, /Pending/);
	assert.doesNotMatch(expired, /<1%|100%|13:00/);
});

test("invalid windows and unrelated model limits never become free quota", () => {
	for (const used_percent of [null, -5, 102, "5", undefined, NaN]) {
		assert.deepEqual(parseQuota({ rate_limit: { primary_window: { ...weekly, used_percent } },
			additional_rate_limits: [{ rate_limit: { primary_window: weekly } }] }, now), []);
	}
	assert.deepEqual(parseQuota({ rate_limit: { primary_window: { ...weekly, used_percent: 100 },
		secondary_window: { ...weekly, used_percent: 0 } } }, now).map(w => w.remaining), [0, 100]);
});

test("ignore past or fulfilled signals, historical peak hours and cadence; keep 0%", () => {
	const data = parseForecast({
		official_signal: { at: new Date(now - 1000).toISOString(), window: deadline },
		last_reset_at: new Date(now).toISOString(), time_window: { start_hour: 4, end_hour: 7 },
		probabilities: { rounded_24h: 90 }, reset_outlook: { probabilities: { rounded_24h: 0, rounded_48h: 9 } },
	}, now);
	assert.equal(data.when, undefined);
	assert.match(render({ quota, forecast: { data } })[0], /Community forecast model 24h 0% \/ 48h 9% codex-reset\.com$/);
	assert.equal(parseForecast({ official_signal: { window: deadline } }, tomorrow.getTime()).when, undefined);
	assert.equal(parseForecast({ time_window: { label: "4 AM" }, pace: { days: 6 } }).when, undefined);
});

test("forecast ranges, exact targets and an unavailable account remain distinct", () => {
	const data = parseForecast({ official_signal: { window: {
		start_at: tomorrow.toISOString(), end_at: new Date(tomorrow.getTime() + 3600_000).toISOString(),
	} } }, now);
	const state: State = { quota: { problem: { code: "login" } }, forecast: { data } };
	assert.match(render(state)[0], /\/login openai-codex.+Community forecast tomorrow 06:30–07:30/);
	const managed = { ...state, accountMenu: true };
	assert.match(render(managed)[0], /\/gpt.+Community forecast tomorrow 06:30–07:30/);
	assert.match(details(managed, now), /\/gpt to sign in again/);
	assert.equal(parseForecast({ official_signal: { window: { target_at: tomorrow.toISOString() } } }, now).when?.kind, "target");
});

test("never round partial quota up to full; label same-duration slots and missing resets", () => {
	const data = parseQuota({ rate_limit: {
		primary_window: { limit_window_seconds: 3600, used_percent: 0.1 },
		secondary_window: { limit_window_seconds: 3600, used_percent: 100 },
	} }, now);
	const state = { quota: { data }, forecast: {} };
	assert.match(render(state).at(-1)!, /primary 1h <100%  secondary 1h 0%/);
	assert.match(details(state, now), /reset time unknown/);
});

test("unknown source age is not the local check time; expired odds disappear everywhere", () => {
	const state: State = { quota, forecast: success({}, community, { p24: 17 }, now) };
	assert.match(details(state, now), /Source updated · unknown/);
	state.forecast = success({}, community, { p24: 17, updatedAt: now - 7199_000 }, now);
	assert.match(render(state, now + 999)[0], /17%/);
	assert.equal(status(state, "forecast", now + 1000), "Expired");
	assert.doesNotMatch(details(state, now + 1000) + render(state, now + 1000).join(), /17%/);
});

test("missing age in mixed forecasts cannot borrow a timestamp, and empty plans are unavailable", () => {
	const recent = new Date(now).toISOString();
	for (const [root, nested] of [[recent, undefined], [undefined, recent]]) {
		const data = parseForecast({ updated_at: root, official_signal: { window: deadline },
			reset_outlook: { updated_at: nested, probabilities } }, now);
		const state = { quota: { data: [] }, forecast: success({}, community, data, now) };
		assert.equal(status(state, "forecast", now), "Age unknown");
		assert.equal(status(state, "quota", now), "No data");
		assert.match(details(state, now), /Source updated · partially unknown/);
		assert.match(render(state)[0], /Quota: No data/);
	}
});

test("range start, midnight and end are distinct local-time boundaries", () => {
	const end = tomorrow.getTime();
	const start = new Date(2030, 11, 31, 0, 5).getTime();
	const state = { quota, forecast: { data: { when: { kind: "range", start, at: end }, commitmentScore: 80 } } };
	assert.match(render(state, start - 300_001)[0], /tomorrow 00:05–06:30/);
	assert.match(render(state, start - 300_000)[0], /Community forecast 00:05–06:30/);
	assert.match(render(state, start)[0], /now–06:30/);
	assert.match(render(state, end)[0], /Community forecast Pending/);
	assert.doesNotMatch(details(state, end), /80\/100|06:30/);
});
