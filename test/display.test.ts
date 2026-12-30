import assert from "node:assert/strict";
import test from "node:test";
import { parseForecast } from "../src/data.ts";
import { detailRows, status, statusLines } from "../src/view.ts";
import type { State } from "../src/monitor.ts";
import { success } from "../src/policy.ts";

function details(state: State, at: number) {
	return detailRows(state, at).join("\n");
}

// Synthetic fixtures exercise a year boundary without recording a user's quota or schedule.
const now = new Date(2030, 11, 30, 12).getTime();
const tomorrow = new Date(2030, 11, 31, 6, 30);
const deadline = { target_kind: "deadline", target_at: tomorrow.toISOString() };
const probabilities = { rounded_24h: 22, rounded_48h: 39 };
function render(state: State, at = now) {
	return statusLines(state, at, { fg: (_, text) => text }, text => text);
}

test("local clock, source attribution and a dated forecast deadline", () => {
	const data = parseForecast({ reset_outlook: {
		probabilities: { ...probabilities, commitment_floor_percent: 84 }, display_signal: { window: deadline },
	} }, now);
	const state = { data };
	assert.equal(render(state)[0], "Community forecast by tomorrow 06:30 signal 84/100 · codex-reset.com");
	assert.match(render(state)[1], /Forecast by tmrw 06:30 signal 84\/100 · codex-reset\.com$/);
	assert.match(details(state, now), /codex-reset\.com \(community, unofficial\)\nForecast deadline · 2030-12-31 06:30:00 .*\nCommitment score · 84\/100 \(signal strength, not a probability\)\nModel probability · 24h 22% \/ 48h 39%/);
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
	const state = { data };
	assert.equal(data.when, undefined);
	for (const row of render(state).slice(0, 2)) assert.match(row, /promise signal 83\/100 · codex-reset\.com$/);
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
		assert.match(render({ data })[0], /Community forecast model 24h 22% \/ 48h 39% · codex-reset\.com$/);
	}
});

test("only a valid score for the announced time is shown, including zero", () => {
	function line(value: unknown) {
		const data = parseForecast({ official_signal: { window: deadline },
			probabilities: { ...probabilities, commitment_floor_percent: value } }, now);
		return render({ data })[0];
	}
	assert.match(line(0), /by tomorrow 06:30 signal 0\/100 · codex-reset\.com$/);
	for (const invalid of [undefined, null, "84", -1, 101]) assert.match(line(invalid), /by tomorrow 06:30 · codex-reset\.com$/);
});

test("ignore past or fulfilled signals, historical peak hours and cadence; keep 0%", () => {
	const data = parseForecast({
		official_signal: { at: new Date(now - 1000).toISOString(), window: deadline },
		last_reset_at: new Date(now).toISOString(), time_window: { start_hour: 4, end_hour: 7 },
		probabilities: { rounded_24h: 90 }, reset_outlook: { probabilities: { rounded_24h: 0, rounded_48h: 9 } },
	}, now);
	assert.equal(data.when, undefined);
	assert.match(render({ data })[0], /Community forecast model 24h 0% \/ 48h 9% · codex-reset\.com$/);
	assert.equal(parseForecast({ official_signal: { window: deadline } }, tomorrow.getTime()).when, undefined);
	assert.equal(parseForecast({ time_window: { label: "4 AM" }, pace: { days: 6 } }, now).when, undefined);
});

test("forecast ranges and exact targets remain distinct", () => {
	const data = parseForecast({ official_signal: { window: {
		start_at: tomorrow.toISOString(), end_at: new Date(tomorrow.getTime() + 3600_000).toISOString(),
	} } }, now);
	assert.match(render({ data })[0], /Community forecast tomorrow 06:30–07:30/);
	assert.equal(parseForecast({ official_signal: { window: { target_at: tomorrow.toISOString() } } }, now).when?.kind, "target");
});

test("unknown source age is not the local check time; expired odds disappear everywhere", () => {
	let state = success({}, { p24: 17 }, now);
	assert.match(details(state, now), /Source updated · unknown/);
	state = success({}, { p24: 17, updatedAt: now - 7199_000 }, now);
	assert.match(render(state, now + 999)[0], /17%/);
	assert.equal(status(state, now + 1000), "Expired");
	assert.doesNotMatch(details(state, now + 1000) + render(state, now + 1000).join(), /17%/);
});

test("missing age in mixed forecasts cannot borrow a timestamp", () => {
	const recent = new Date(now).toISOString();
	for (const [root, nested] of [[recent, undefined], [undefined, recent]]) {
		const data = parseForecast({ updated_at: root, official_signal: { window: deadline },
			reset_outlook: { updated_at: nested, probabilities } }, now);
		const state = success({}, data, now);
		assert.equal(status(state, "forecast", now), "Age unknown");
		assert.match(details(state, now), /Source updated · partially unknown/);
	}
});

test("range start, midnight and end are distinct local-time boundaries", () => {
	const end = tomorrow.getTime();
	const start = new Date(2030, 11, 31, 0, 5).getTime();
	const state = { data: { when: { kind: "range", start, at: end }, commitmentScore: 80 } };
	assert.match(render(state, start - 300_001)[0], /tomorrow 00:05–06:30/);
	assert.match(render(state, start - 300_000)[0], /Community forecast 00:05–06:30/);
	assert.match(render(state, start)[0], /now–06:30/);
	assert.match(render(state, end)[0], /Community forecast Pending/);
	assert.doesNotMatch(details(state, end), /80\/100|06:30/);
});
