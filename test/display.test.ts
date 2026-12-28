import assert from "node:assert/strict";
import test from "node:test";
import { parseForecast, parseQuota } from "../src/data.ts";
import { details, statusLines, type State } from "../src/view.ts";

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
	assert.equal(render(state)[0], "GPT  周剩余 68% ↻ 01/04 09:15  ·  预测 明天 06:30 前 (84%) codex-reset.com");
	assert.match(render(state)[1], /明06:30前 84% codex-reset\.com$/);
	assert.match(details(state, now), /2031-01-04 09:15:00 重置/);
	assert.match(details(state, now), /https:\/\/codex-reset\.com\/.*\n明天 06:30 前 \(84%\) · 模型概率 24h 22% \/ 48h 39%/);
	assert.equal(render(state).at(-1), "GPT 周 68%");
	assert.doesNotMatch(render(state, tomorrow.getTime())[0], /明天|06:30|84%/);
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
	assert.match(render(state)[0], /预测 已承诺 \(83%\) codex-reset\.com$/);
	assert.match(render(state)[1], /预测 已承诺 83% codex-reset\.com$/);
	assert.match(details(state, now), /已承诺 \(83%\) · 暂无明确时间 · 模型概率 24h 18% \/ 48h 33%/);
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
		assert.match(render({ quota, forecast: { data } })[0], /预测 24h 22% \/ 48h 39% codex-reset\.com$/);
	}
});

test("only a valid score for the announced time is shown, including zero", () => {
	function line(value: unknown) {
		const data = parseForecast({ official_signal: { window: deadline },
			probabilities: { ...probabilities, commitment_floor_percent: value } }, now);
		return render({ quota, forecast: { data } })[0];
	}
	assert.match(line(0), /明天 06:30 前 \(0%\) codex-reset\.com$/);
	for (const invalid of [undefined, null, "84", -1, 101]) assert.match(line(invalid), /明天 06:30 前 codex-reset\.com$/);
});

test("uses the real lengths and remaining values, with reset_after_seconds fallback", () => {
	const data = parseQuota({ rate_limit: { primary_window: weekly, secondary_window: {
		used_percent: 99.8, limit_window_seconds: 18000, reset_after_seconds: 3600,
	} } }, now);
	assert.equal(data[0].resetAt, now + 3600_000);
	const state = { quota: { data }, forecast: { error: "连接失败" } };
	assert.match(render(state)[0], /5h 剩余 <1% ↻ 13:00.+周剩余 68%.+预测 —/);
	const expired = render(state, now + 3600_000)[0];
	assert.match(expired, /待更新/);
	assert.doesNotMatch(expired, /<1%|100%|13:00/);
});

test("invalid windows and unrelated model limits never become free quota", () => {
	for (const used_percent of [null, -5, 102, "5", undefined, NaN]) {
		assert.deepEqual(parseQuota({ rate_limit: { primary_window: { ...weekly, used_percent } },
			additional_rate_limits: [{ rate_limit: { primary_window: weekly } }] }), []);
	}
	assert.deepEqual(parseQuota({ rate_limit: { primary_window: { ...weekly, used_percent: 100 },
		secondary_window: { ...weekly, used_percent: 0 } } }).map(w => w.remaining), [0, 100]);
});

test("ignore past or fulfilled signals, historical peak hours and cadence; keep 0%", () => {
	const data = parseForecast({
		official_signal: { at: new Date(now - 1000).toISOString(), window: deadline },
		last_reset_at: new Date(now).toISOString(), time_window: { start_hour: 4, end_hour: 7 },
		probabilities: { rounded_24h: 90 }, reset_outlook: { probabilities: { rounded_24h: 0, rounded_48h: 9 } },
	}, now);
	assert.equal(data.when, undefined);
	assert.match(render({ quota, forecast: { data } })[0], /预测 24h 0% \/ 48h 9% codex-reset\.com$/);
	assert.equal(parseForecast({ official_signal: { window: deadline } }, tomorrow.getTime()).when, undefined);
	assert.equal(parseForecast({ time_window: { label: "4 AM" }, pace: { days: 6 } }).when, undefined);
});

test("forecast ranges, exact targets and an unavailable account remain distinct", () => {
	const data = parseForecast({ official_signal: { window: {
		start_at: tomorrow.toISOString(), end_at: new Date(tomorrow.getTime() + 3600_000).toISOString(),
	} } }, now);
	const state = { quota: { error: "/login openai-codex" }, forecast: { data } };
	assert.match(render(state)[0], /\/login openai-codex.+预测 明天 06:30–07:30/);
	const managed = { ...state, accountMenu: true };
	assert.match(render(managed)[0], /\/gpt.+预测 明天 06:30–07:30/);
	assert.match(details(managed, now), /\/gpt 重新授权/);
	assert.equal(parseForecast({ official_signal: { window: { target_at: tomorrow.toISOString() } } }, now).when?.kind, "target");
});
