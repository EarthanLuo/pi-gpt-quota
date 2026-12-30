import { isDeepStrictEqual } from "node:util";
import type { Forecast, QuotaWindow } from "./data.ts";
import type { Failure } from "./sources.ts";

const minute = 60_000;
export type Trigger = "startup" | "periodic" | "reset" | "retry" | "account" | "manual" | "settled";
export interface Problem { code: Failure; status?: number; retryAt?: number; absolute?: boolean }
export interface Snapshot<T> {
	data?: T;
	checkedAt?: number;
	changed?: boolean;
	staleAt?: number;
	problem?: Problem;
	loading?: boolean;
	attempt?: { at: number; reason: Trigger; adjustedAt?: number };
	next?: { at: number; reason: Trigger };
	blockedUntil?: number;
	retryDate?: number;
	failures?: number;
	accountBurst?: number;
}
export interface Policy<T> {
	interval: number;
	minGap: number;
	resets: (data: T) => number[];
	sourceExpiry?: (data: T, now: number) => number | undefined;
}
export const personal: Policy<QuotaWindow[]> = {
	interval: 5 * minute, minGap: 15_000,
	resets: windows => windows.flatMap(w => w.resetAt === undefined ? [] : [w.resetAt]),
};
export const community: Policy<Forecast> = {
	interval: 15 * minute, minGap: minute,
	resets: f => f.when ? [f.when.at] : [],
	sourceExpiry: ({ updatedAt, invalidUpdate }, now) => {
		if (invalidUpdate) return now;
		if (updatedAt === undefined) return;
		return updatedAt > now + 5 * minute ? now : updatedAt + 120 * minute;
	},
};

export function expired(s: Snapshot<unknown>, now: number) {
	return (s.staleAt !== undefined && now >= s.staleAt) || (s.checkedAt !== undefined && now < s.checkedAt);
}

// Keep the recorded wall timestamp for inspection, but rebase relative deadlines after
// a clock change. Do not move absolute reset timestamps or make stale content younger.
function startTime(s: Snapshot<unknown>) { return s.attempt?.adjustedAt ?? s.attempt?.at; }
export function rebase<T>(s: Snapshot<T>, delta: number): Snapshot<T> {
	const start = startTime(s);
	const next = s.next && s.next.reason !== "startup" ? { ...s.next, at: s.next.at + delta } : s.next;
	if (next?.reason === "reset" && s.next) next.at = Math.min(next.at, s.next.at);
	return { ...s, next, blockedUntil: s.blockedUntil ? s.blockedUntil + delta : undefined,
		attempt: s.attempt && start !== undefined ? { ...s.attempt, adjustedAt: start + delta } : undefined,
		staleAt: s.staleAt === undefined ? undefined : Math.min(s.staleAt, s.staleAt + delta) };
}

// A server HTTP-date is absolute. A delay in seconds moves with the monotonic clock.
export function blockedUntil(s: Snapshot<unknown>) { return Math.max(s.blockedUntil ?? 0, s.retryDate ?? 0); }
export function nextAt(s: Snapshot<unknown>) { return Math.max(s.next?.at ?? Infinity, blockedUntil(s)); }
export function manualAt<T>(s: Snapshot<T>, p: Policy<T>) {
	const start = startTime(s);
	return Math.max(blockedUntil(s), start === undefined ? 0 : start + p.minGap,
		s.next?.reason === "account" ? s.next.at : 0);
}

// All times are absolute milliseconds. Only a due job or an explicit eligible trigger may start work.
export function decide<T>(s: Snapshot<T>, p: Policy<T>, now: number, reason: Trigger) {
	if (s.loading) return "joined";
	if (now < blockedUntil(s)) return "cooldown";
	if (s.next?.reason === "account" && now < s.next.at) return "scheduled";
	const start = startTime(s);
	if (reason === "settled" && (s.problem || s.failures || start === undefined || now - start < minute)) return "skip";
	if (reason !== "manual" && reason !== "settled" && (!s.next || now < s.next.at)) return "skip";
	if (now < manualAt(s, p)) return "cooldown";
	return "started";
}

export function success<T>(s: Snapshot<T>, p: Policy<T>, data: T, now: number): Snapshot<T> {
	const normal = now + p.interval;
	const sourceExpiry = p.sourceExpiry?.(data, now) ?? Infinity;
	const resets = p.resets(data);
	// Do not loop at an elapsed boundary if the server still reports the old window.
	const overdue = resets.some(at => at <= now);
	const failures = overdue ? (s.failures ?? 0) + 1 : 0;
	const retry = overdue ? now + backoff(failures) : Infinity;
	const boundary = Math.min(...resets.filter(at => at > now), sourceExpiry > now ? sourceExpiry : Infinity);
	const due = Math.min(normal, boundary, retry);
	return {
		attempt: s.attempt, checkedAt: now, data, failures, accountBurst: s.accountBurst,
		changed: s.data === undefined ? undefined : !isDeepStrictEqual(s.data, data),
		staleAt: Math.min(now + 2 * p.interval, sourceExpiry),
		next: { at: Math.max(due, (startTime(s) ?? now) + p.minGap),
			reason: due === boundary ? "reset" : due === normal ? "periodic" : "retry" },
	};
}

function backoff(failures: number) {
	return Math.min(15, 2 ** Math.min(failures - 1, 4)) * minute;
}

export function failure<T>(s: Snapshot<T>, p: Policy<T>, problem: Problem, now: number): Snapshot<T> {
	const failures = (s.failures ?? 0) + 1;
	const paused = ["login", "unsupported", "offline"].includes(problem.code);
	const retry = problem.code === "changed" ? now + p.minGap : now + backoff(failures);
	const retryDate = problem.absolute ? problem.retryAt : undefined;
	const blockedUntil = Math.max(problem.absolute ? 0 : problem.retryAt ?? 0, problem.code === "rate" ? retry : 0);
	const at = Math.max(blockedUntil, retry, (startTime(s) ?? now) + p.minGap);
	// No personal values are retained on failure: the active identity may have changed silently.
	return { problem, failures, attempt: s.attempt, blockedUntil, retryDate, accountBurst: s.accountBurst,
		next: paused || !Number.isFinite(at) ? undefined : { at, reason: "retry" } };
}

export function invalidate<T>(s: Snapshot<T>, now: number): Snapshot<T> {
	// Coalesce bursts, but never let a stream of events extend the debounce indefinitely.
	if (s.next?.reason === "account") return s;
	const start = startTime(s) ?? now;
	const repeated = s.attempt?.reason === "account" && now - start < personal.minGap;
	const accountBurst = repeated ? Math.min(5, (s.accountBurst ?? 0) + 1) : 0;
	const gap = repeated ? Math.min(personal.minGap, 1000 * 2 ** (accountBurst - 1)) : 0;
	const at = Math.max(now + 150, s.blockedUntil ?? 0, start + gap);
	return { blockedUntil: s.blockedUntil, retryDate: s.retryDate, accountBurst, next: { at, reason: "account" } };
}
