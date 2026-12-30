import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Forecast, QuotaWindow } from "./data.ts";
import type { State } from "./monitor.ts";
import { blockedUntil, community, expired, manualAt, nextAt, personal, type Snapshot, type Trigger } from "./policy.ts";
import { FORECAST_SITE, LOGIN, type Failure } from "./sources.ts";

const site = new URL(FORECAST_SITE).hostname;
const pad = (n: number) => String(n).padStart(2, "0");
const failures: Record<Failure, string> = {
	changed: "Account changed", login: "Login required", unsupported: "Unsupported endpoint", offline: "Offline",
	timeout: "Timed out", network: "Connection failed", invalid: "Invalid response", rate: "Rate limited",
	service: "Service unavailable", http: "Request failed", empty: "No data",
};
const reasons: Record<Trigger, string> = {
	startup: "startup", periodic: "scheduled", reset: "reset", retry: "retry", account: "account change",
	manual: "manual", settled: "conversation end",
};
function clock(d: Date) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function exact(time: number) {
	if (!Number.isFinite(time) || Math.abs(time) > 8.64e15) return "time out of range";
	const d = new Date(time);
	const offset = -d.getTimezoneOffset(), abs = Math.abs(offset);
	const zone = `UTC${offset < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)}:${pad(d.getSeconds())} ${zone}`;
}
function local(time: number, now: number, short: boolean) {
	const d = new Date(time), today = new Date(now);
	if (d.toDateString() === today.toDateString()) return clock(d);
	today.setDate(today.getDate() + 1);
	if (d.toDateString() === today.toDateString()) return (short ? "tmrw " : "tomorrow ") + clock(d);
	return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${clock(d)}`;
}
function duration(seconds: number) {
	if (seconds === 604800) return "week";
	if (seconds % 86400 === 0) return `${seconds / 86400}d`;
	if (seconds % 3600 === 0) return `${seconds / 3600}h`;
	return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}
function label(w: QuotaWindow, windows: QuotaWindow[]) {
	const duplicate = windows.some(other => other.slot !== w.slot && other.seconds === w.seconds);
	return (duplicate ? w.slot === "primary" ? "primary " : "secondary " : "") + duration(w.seconds);
}
const elapsed = (w: QuotaWindow, now: number) => w.resetAt !== undefined && w.resetAt <= now;
function remaining(w: QuotaWindow, now: number) {
	if (elapsed(w, now)) return "Pending";
	if (w.remaining > 0 && w.remaining < 1) return "<1%";
	if (w.remaining < 100 && w.remaining >= 99.5) return "<100%";
	return `${Math.round(w.remaining)}%`;
}
function odds(f: Forecast) {
	return [f.p24 !== undefined && `24h ${f.p24}%`, f.p48 !== undefined && `48h ${f.p48}%`].filter(Boolean).join(" / ");
}
function timing(w: NonNullable<Forecast["when"]>, now: number, short: boolean) {
	const end = local(w.at, now, short);
	if (w.kind === "deadline") return `by ${end}`;
	if (w.kind === "target") return end;
	if (w.start > now && Math.floor(w.start / 60_000) === Math.floor(w.at / 60_000)) {
		return `${end}:${pad(new Date(w.start).getSeconds())}–${clock(new Date(w.at))}:${pad(new Date(w.at).getSeconds())}`;
	}
	const start = w.start <= now ? "now" : local(w.start, now, short);
	const sameDay = new Date(Math.max(w.start, now)).toDateString() === new Date(w.at).toDateString();
	return `${start}–${sameDay ? clock(new Date(w.at)) : end}`;
}
function outlook(f: Forecast, now: number, short: boolean) {
	if (f.when && f.when.at <= now) return odds(f) ? `model ${odds(f)}` : "Pending";
	const title = f.when ? timing(f.when, now, short) : f.promise ? "promise" : "";
	if (!title) return odds(f) ? `model ${odds(f)}` : "no data";
	return title + (f.commitmentScore === undefined ? "" : ` signal ${f.commitmentScore}/100`);
}
function unavailable(s: Snapshot<unknown>, now: number) {
	if (s.problem && !s.loading) return failures[s.problem.code];
	if (s.next?.reason === "account" && now < blockedUntil(s)) return "Backing off";
	if (expired(s, now)) return "Expired";
	if (Array.isArray(s.data) && !s.data.length) return "No data";
	if (!s.data) return s.loading ? "Loading…" : "Pending";
}
export function status(state: State, key: "quota" | "forecast", now: number) {
	const s = state[key];
	if (state.offline) return "Offline";
	if (s.loading) return s.data ? "Refreshing…" : "Loading…";
	const issue = unavailable(s, now);
	if (issue) return issue;
	if (key === "quota") return state.quota.data?.some(w => elapsed(w, now)) ? "Pending" : "OK";
	const f = state.forecast.data;
	if (f?.when && f.when.at <= now) return "Pending";
	if (f?.updatedAt === undefined || f.partialAge) return "Age unknown";
	return "OK";
}

export function statusLines(state: State, now: number, theme: Pick<Theme, "fg">, link: (text: string) => string) {
	const { quota, forecast } = state;
	const dim = (text: string) => theme.fg("dim", text);
	const muted = (text: string) => theme.fg("muted", text);
	const dot = dim("  ·  ");
	const windows = (size: "wide" | "short" | "minimal") => {
		const issue = unavailable(quota, now);
		if (issue || !quota.data) {
			const login = issue === failures.login ? (state.accountMenu ? " /gpt" : ` ${LOGIN}`) : "";
			return muted(`Quota: ${issue}${size !== "minimal" ? login : ""}`);
		}
		return quota.data.map((w, _, all) => {
			const name = label(w, all);
			const color = elapsed(w, now) ? "dim" : w.remaining === 0 ? "error" : w.remaining <= 10 ? "warning" : "accent";
			const reset = size !== "minimal" && w.resetAt !== undefined && !elapsed(w, now)
				? dim(` ↻${size === "wide" ? " " : ""}${w.estimated ? "~" : ""}${local(w.resetAt, now, size !== "wide")}`) : "";
			return muted(size === "wide" ? `${name} left ` : `${name} `)
				+ theme.fg(color, remaining(w, now)) + reset;
		}).join(size === "wide" ? dot : "  ");
	};
	const prediction = (short: boolean) => {
		const issue = unavailable(forecast, now);
		if (issue || !forecast.data) return dim(`Forecast: ${issue}`);
		return muted(`${link(short ? "Forecast" : "Community forecast")} ${outlook(forecast.data, now, short)}`) + dim(` ${link(site)}`);
	};
	const name = muted("GPT");
	if (state.offline) return [muted("GPT offline")];
	const wide = `${name}  ${windows("wide")}`;
	const short = `${name} ${windows("short")}`;
	return [wide + dot + prediction(false), short + dim(" · ") + prediction(true), wide, short, `${name} ${windows("minimal")}`];
}

function metadata(s: Snapshot<unknown>, now: number, manual: number) {
	const rows: string[] = [];
	if (s.attempt) rows.push(`Last request · ${reasons[s.attempt.reason]} · ${exact(s.attempt.at)}`);
	if (s.checkedAt !== undefined) {
		const change = s.changed === undefined ? "" : s.changed ? " · changed" : " · unchanged";
		rows.push(`Last read · ${exact(s.checkedAt)}${change}`);
	}
	if (s.problem?.status) rows.push(`Response status · HTTP ${s.problem.status}`);
	if (s.next) rows.push(`Next ${reasons[s.next.reason]} · ${exact(nextAt(s))}`);
	else if (!s.loading) rows.push("Automatic refresh paused");
	if (!s.loading && manual > now) rows.push(`Manual retry after · ${exact(manual)}`);
	return rows;
}

export function detailRows(state: State, key: "quota" | "forecast", now: number) {
	if (state.offline) return ["No queries in offline mode. Use an online session."];
	const { quota, forecast } = state;
	const rows: string[] = [];
	if (key === "quota") {
		rows.push("ChatGPT plan · openai-codex");
		if (quota.problem?.code === "login") rows.push(state.accountMenu ? "Use /gpt to sign in again or add an account." : `Use ${LOGIN} to sign in, then manually refresh personal quota.`);
		if (quota.problem?.code === "unsupported") rows.push("Only the built-in official Codex endpoint is supported.");
		if (quota.data && !expired(quota, now)) for (const w of quota.data) {
			const reset = w.resetAt === undefined ? "reset time unknown" : `${w.estimated ? "~" : ""}${exact(w.resetAt)} (reset)`;
			rows.push(`${label(w, quota.data)} quota · ${remaining(w, now)} left · ${reset}`);
		}
	} else {
		rows.push(`Source · ${site} (community, unofficial)`);
		const f = forecast.data;
		if (f && !expired(forecast, now)) {
			const w = f.when;
			const elapsed = w && w.at <= now;
			if (elapsed) rows.push("Last forecast window ended");
			else {
				if (w && f.promise) rows.push("Community signal: promise");
				if (w?.kind === "range") rows.push(`Forecast range · ${exact(w.start)} to ${exact(w.at)}`);
				else if (w) rows.push(`${w.kind === "deadline" ? "Forecast deadline" : "Forecast target"} · ${exact(w.at)}`);
				else rows.push(f.promise ? "Promise signal · no specific time" : "No specific time");
				if (f.commitmentScore !== undefined) rows.push(`Commitment score · ${f.commitmentScore}/100 (signal strength, not a probability)`);
			}
			if (odds(f)) rows.push(`Model probability · ${odds(f)}`);
		}
		rows.push("Global or added-storage reset forecast; does not guarantee personal quota recovery.");
		if (f) {
			const age = f.invalidUpdate ? "invalid time" : f.partialAge ? "partially unknown" : f.updatedAt === undefined ? "unknown" : exact(f.updatedAt);
			rows.push(`Source updated · ${age}`);
		}
	}
	const at = key === "quota" ? manualAt(quota, personal) : manualAt(forecast, community);
	return [...rows, ...metadata(state[key], now, at)];
}
