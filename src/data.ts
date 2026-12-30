export interface QuotaWindow {
	slot: "primary" | "secondary";
	seconds: number;
	remaining: number;
	resetAt?: number;
	estimated?: boolean;
}

export interface Forecast {
	when?: { kind: "deadline"; at: number } | { kind: "target"; at: number } | { kind: "range"; start: number; at: number };
	promise?: boolean;
	commitmentScore?: number;
	p24?: number;
	p48?: number;
	updatedAt?: number;
	invalidUpdate?: true;
	partialAge?: true;
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function percent(value: unknown): number | undefined {
	return typeof value === "number" && value >= 0 && value <= 100 ? value : undefined;
}

function windowFrom(value: unknown, slot: QuotaWindow["slot"], now: number): QuotaWindow | undefined {
	const window = record(value);
	const seconds = window.limit_window_seconds;
	const used = percent(window.used_percent);
	if (used === undefined || typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) return;
	const parsed: QuotaWindow = { slot, seconds, remaining: 100 - used };
	const absolute = window.reset_at;
	const delay = window.reset_after_seconds;
	// The absolute field is Unix seconds, not milliseconds. Keep it even when due.
	if (typeof absolute === "number" && Number.isSafeInteger(absolute) && absolute > 0 && absolute < 1e11 &&
		absolute * 1000 <= now + (seconds + 300) * 1000) {
		parsed.resetAt = absolute * 1000;
	} else if (typeof delay === "number" && Number.isSafeInteger(delay) && delay >= 0 && delay <= seconds) {
		const resetAt = now + delay * 1000;
		if (Number.isSafeInteger(now) && Math.abs(now) <= 8.64e15 && Number.isSafeInteger(resetAt) && Math.abs(resetAt) <= 8.64e15) {
			parsed.resetAt = resetAt;
			parsed.estimated = true;
		}
	}
	return parsed;
}

export function parseQuota(payload: unknown, now: number): QuotaWindow[] {
	const limit = record(record(payload).rate_limit);
	return [windowFrom(limit.primary_window, "primary", now), windowFrom(limit.secondary_window, "secondary", now)]
		.filter((w): w is QuotaWindow => w !== undefined)
		.sort((a, b) => a.seconds - b.seconds);
}

function timestamp(value: unknown): number | undefined {
	if (typeof value !== "string") return;
	const match = /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(value);
	if (!match) return;
	const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
	if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return;
	const time = Date.parse(value);
	return Number.isFinite(time) ? time : undefined;
}

function prediction(value: unknown, now: number): Forecast["when"] {
	const window = record(value);
	// A supplied target is authoritative, even if it is invalid or has elapsed.
	if (window.target_at != null || window.target_kind === "deadline") {
		const at = timestamp(window.target_at ?? window.end_at);
		if (at !== undefined && at > now) {
			return window.target_kind === "deadline" ? { kind: "deadline", at } : { kind: "target", at };
		}
		return;
	}
	const start = timestamp(window.start_at);
	const end = timestamp(window.end_at);
	if (start !== undefined && end !== undefined && start < end && end > now) return { kind: "range", start, at: end };
}

function signalFrom(root: Record<string, unknown>, outlook: Record<string, unknown>, modern: boolean, now: number): Forecast {
	const forecast: Forecast = {};
	const rawSignal = modern ? outlook.display_signal : root.official_signal;
	const signal = record(rawSignal);
	const sent = timestamp(signal.at);
	if (signal.at != null && (sent === undefined || sent > now + 300_000)) return forecast;
	for (const raw of [record(outlook.last_opportunity).at, root.last_reset_at]) {
		if (raw == null) continue;
		const last = timestamp(raw);
		if (last === undefined || sent === undefined || sent <= last) return forecast;
	}
	if (!modern && rawSignal == null) {
		const when = prediction(root.teased_window, now);
		if (when) forecast.when = when;
		return forecast;
	}

	const when = prediction(signal.window, now);
	const promise = signal.signal_type === "promise" && (when !== undefined || signal.window == null);
	if (when) forecast.when = when;
	if (promise) forecast.promise = true;
	if (when || promise) {
		const source = record(modern ? outlook.probabilities : root.probabilities);
		const score = percent(source.commitment_floor_percent);
		if (score !== undefined) forecast.commitmentScore = score;
	}
	return forecast;
}

export function parseForecast(payload: unknown, now: number): Forecast {
	const root = record(payload);
	const outlook = record(root.reset_outlook);
	// An explicit modern signal field, even null, supersedes the legacy signal.
	const modern = Object.hasOwn(outlook, "display_signal");
	const forecast = signalFrom(root, outlook, modern, now);
	const odds = record(outlook.probabilities ?? root.probabilities);
	const p24 = percent(odds.rounded_24h), p48 = percent(odds.rounded_48h);
	if (p24 !== undefined) forecast.p24 = p24;
	if (p48 !== undefined) forecast.p48 = p48;

	// A fresh envelope must not lend its timestamp to older content from another schema.
	const sources = new Set<Record<string, unknown>>();
	if (forecast.when || forecast.promise) sources.add(modern ? outlook : root);
	if (p24 !== undefined || p48 !== undefined) sources.add(outlook.probabilities != null ? outlook : root);
	for (const source of sources) {
		const raw = source.updated_at;
		if (raw == null) {
			if (sources.size > 1 && [...sources].some(s => s.updated_at != null)) forecast.partialAge = true;
			continue;
		}
		const at = timestamp(raw);
		if (at === undefined || at > now + 300_000) forecast.invalidUpdate = true;
		if (at !== undefined) forecast.updatedAt = Math.min(forecast.updatedAt ?? Infinity, at);
	}
	return forecast;
}
