export interface QuotaWindow {
	seconds: number;
	remaining: number;
	resetAt?: number;
}

export interface Forecast {
	when?: { kind: "deadline" | "target" | "range"; start?: number; at: number };
	commitmentScore?: number;
	p24?: number;
	p48?: number;
	updatedAt?: number;
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function percent(value: unknown): number | undefined {
	return typeof value === "number" && value >= 0 && value <= 100 ? value : undefined;
}

function windowFrom(value: unknown, now: number): QuotaWindow | undefined {
	const window = record(value);
	const seconds = window.limit_window_seconds;
	const used = percent(window.used_percent);
	if (used === undefined || typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) return;
	const absolute = window.reset_at;
	const delay = window.reset_after_seconds;
	let resetAt: number | undefined;
	if (typeof absolute === "number" && absolute > 0 && absolute < 1e11) resetAt = absolute * 1000;
	else if (typeof delay === "number" && delay >= 0 && delay <= seconds) resetAt = now + delay * 1000;
	return { seconds, remaining: 100 - used, resetAt };
}

export function parseQuota(payload: unknown, now = Date.now()): QuotaWindow[] {
	// The primary window is weekly on some plans. Do not assume a 5h allowance.
	const limit = record(record(payload).rate_limit);
	return [limit.primary_window, limit.secondary_window]
		.map(value => windowFrom(value, now))
		.filter((w): w is QuotaWindow => !!w)
		.sort((a, b) => a.seconds - b.seconds);
}

function timestamp(value: unknown): number | undefined {
	if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return;
	const time = Date.parse(value);
	return Number.isFinite(time) ? time : undefined;
}

function prediction(value: unknown, now: number): Forecast["when"] {
	const window = record(value);
	const target = timestamp(window.target_at);
	const end = timestamp(window.end_at);
	const start = timestamp(window.start_at);
	if (window.target_kind === "deadline") {
		const at = target ?? end;
		if (at && at > now) return { kind: "deadline", at };
	} else if (target && target > now) {
		return { kind: "target", at: target };
	} else if (end && end > now && start && start < end) {
		return { kind: "range", start, at: end };
	}
}

export function parseForecast(payload: unknown, now = Date.now()): Forecast {
	const root = record(payload);
	const outlook = record(root.reset_outlook);
	const signal = record(outlook.display_signal ?? root.official_signal);
	const last = timestamp(record(outlook.last_opportunity).at) ?? timestamp(root.last_reset_at);
	const sent = timestamp(signal.at);
	const odds = record(outlook.probabilities ?? root.probabilities);
	const fulfilled = last !== undefined && sent !== undefined && sent <= last;
	let when: Forecast["when"];
	let commitmentScore: number | undefined;
	if (!fulfilled) {
		when = prediction(signal.window, now);
		// A promise can lack timing. Never turn an expired window into an undated promise.
		if (when || (signal.window == null && signal.signal_type === "promise")) {
			const source = outlook.display_signal ? odds : record(root.probabilities);
			commitmentScore = percent(source.commitment_floor_percent);
		} else if (signal.window == null) {
			when = prediction(root.teased_window, now);
		}
	}
	return {
		when,
		commitmentScore,
		p24: percent(odds.rounded_24h),
		p48: percent(odds.rounded_48h),
		updatedAt: timestamp(outlook.updated_at ?? root.updated_at),
	};
}
