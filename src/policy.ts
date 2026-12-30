import { isDeepStrictEqual } from "node:util";
import type { Forecast } from "./data.ts";
import type { Failure } from "./sources.ts";

const minute = 60_000;
const interval = 15 * minute;
export type Trigger = "startup" | "periodic" | "boundary" | "retry" | "manual";
export interface Problem { code: Failure; status?: number; retryAt?: number; absolute?: boolean }
export interface Snapshot {
	data?: Forecast;
	checkedAt?: number;
	changed?: boolean;
	staleAt?: number;
	problem?: Problem;
	loading?: boolean;
	attempt?: { at: number; reason: Trigger; adjustedAt?: number };
	next?: { at: number; reason: Exclude<Trigger, "manual"> };
	blockedUntil?: number;
	retryDate?: number;
	failures?: number;
}

function sourceExpiry({ updatedAt, invalidUpdate }: Forecast, now: number) {
	if (invalidUpdate) return now;
	if (updatedAt === undefined) return Infinity;
	return updatedAt > now + 5 * minute ? now : updatedAt + 120 * minute;
}

export function expired(s: Snapshot, now: number) {
	return (s.staleAt !== undefined && now >= s.staleAt) || (s.checkedAt !== undefined && now < s.checkedAt);
}

// Rebase relative deadlines, keeping the wall time of the observed attempt for inspection.
// Do not move absolute forecast timestamps or make stale content younger.
function startTime(s: Snapshot) { return s.attempt?.adjustedAt ?? s.attempt?.at; }
export function rebase(s: Snapshot, delta: number): Snapshot {
	const start = startTime(s);
	const next = s.next && s.next.reason !== "startup" ? { ...s.next, at: s.next.at + delta } : s.next;
	if (next?.reason === "boundary" && s.next) next.at = Math.min(next.at, s.next.at);
	const rebased = { ...s, next, blockedUntil: s.blockedUntil ? s.blockedUntil + delta : undefined,
		attempt: s.attempt && start !== undefined ? { ...s.attempt, adjustedAt: start + delta } : undefined,
		staleAt: s.staleAt === undefined ? undefined : Math.min(s.staleAt, s.staleAt + delta) };
	if (next && next.reason !== "startup") next.at = Math.max(next.at, manualAt({ ...rebased, retryDate: undefined }));
	return rebased;
}

// A server HTTP-date is absolute. A delay in seconds moves with the monotonic clock.
function blockedUntil(s: Snapshot) { return Math.max(s.blockedUntil ?? 0, s.retryDate ?? 0); }
export function nextAt(s: Snapshot) { return Math.max(s.next?.at ?? Infinity, blockedUntil(s)); }
export function manualAt(s: Snapshot) {
	const start = startTime(s);
	return Math.max(blockedUntil(s), start === undefined ? 0 : start + minute);
}

export function decide(s: Snapshot, now: number, reason: Trigger) {
	if (s.loading) return "joined";
	if (now < blockedUntil(s)) return "cooldown";
	if (reason !== "manual" && (!s.next || now < s.next.at)) return "skip";
	if (now < manualAt(s)) return "cooldown";
	return "started";
}

export function success(s: Snapshot, data: Forecast, now: number): Snapshot {
	const normal = now + interval;
	const expiry = sourceExpiry(data, now);
	const end = data.when?.at ?? Infinity;
	// A prediction can lapse between parsing and publication. Do not loop on the boundary.
	const failures = end <= now ? (s.failures ?? 0) + 1 : 0;
	const retry = failures ? now + backoff(failures) : Infinity;
	const boundary = Math.min(end > now ? end : Infinity, expiry > now ? expiry : Infinity);
	const due = Math.min(normal, boundary, retry);
	return {
		attempt: s.attempt, checkedAt: now, data, failures,
		changed: s.data === undefined ? undefined : !isDeepStrictEqual(s.data, data),
		staleAt: Math.min(now + 2 * interval, expiry),
		next: { at: Math.max(due, (startTime(s) ?? now) + minute),
			reason: due === boundary ? "boundary" : due === normal ? "periodic" : "retry" },
	};
}

function backoff(failures: number) {
	return Math.min(15, 2 ** Math.min(failures - 1, 4)) * minute;
}

export function failure(s: Snapshot, problem: Problem, now: number): Snapshot {
	const failures = (s.failures ?? 0) + 1;
	const retry = now + backoff(failures);
	const retryDate = problem.absolute ? problem.retryAt : undefined;
	const blockedUntil = Math.max(problem.absolute ? 0 : problem.retryAt ?? 0, problem.code === "rate" ? retry : 0);
	const at = Math.max(blockedUntil, retry, (startTime(s) ?? now) + minute);
	return { problem, failures, attempt: s.attempt, blockedUntil, retryDate,
		next: problem.code === "offline" || !Number.isFinite(at) ? undefined : { at, reason: "retry" } };
}
