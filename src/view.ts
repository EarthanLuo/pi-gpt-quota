import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Forecast } from "./data.ts";
import type { State } from "./monitor.ts";
import { expired, manualAt, nextAt, type Snapshot, type Trigger } from "./policy.ts";
import { FORECAST_SITE, type Failure } from "./sources.ts";

const site = new URL(FORECAST_SITE).hostname;
const pad = (n: number) => String(n).padStart(2, "0");
const failures: Record<Failure, string> = {
	offline: "Offline",
	timeout: "Timed out", network: "Connection failed", invalid: "Invalid response", rate: "Rate limited",
	service: "Service unavailable", http: "Request failed", empty: "No data",
};
const reasons: Record<Trigger, string> = {
	startup: "startup", periodic: "scheduled", boundary: "forecast boundary", retry: "retry", manual: "manual",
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
function outlook(f: Forecast, now: number, short: boolean, score = true) {
	if (f.when && f.when.at <= now) return odds(f) ? `model ${odds(f)}` : "Pending";
	const title = f.when ? timing(f.when, now, short) : f.promise ? "promise" : "";
	if (!title) return odds(f) ? `model ${odds(f)}` : "no data";
	return title + (!score || f.commitmentScore === undefined ? "" : ` signal ${f.commitmentScore}/100`);
}
function unavailable(s: State, now: number) {
	if (s.offline) return "Offline";
	if (s.problem && !s.loading) return failures[s.problem.code];
	if (expired(s, now)) return "Expired";
	if (!s.data) return s.loading ? "Loading…" : "Pending";
}
export function status(s: State, now: number) {
	const issue = unavailable(s, now);
	if (issue) return issue;
	if (s.loading) return "Refreshing…";
	const f = s.data;
	if (f?.when && f.when.at <= now) return "Pending";
	if (f?.updatedAt === undefined || f.partialAge) return "Age unknown";
	return "OK";
}

export function statusLines(s: State, now: number, theme: Pick<Theme, "fg">, link: (text: string) => string) {
	const dim = (text: string) => theme.fg("dim", text);
	const muted = (text: string) => theme.fg("muted", text);
	const attribution = dim(` · ${link(site)}`);
	const issue = unavailable(s, now);
	if (issue || !s.data) {
		const text = muted(`${link("Forecast")}: ${issue}`);
		return [text + attribution, text, muted(`${link("Forecast")} /quota`)];
	}
	const full = outlook(s.data, now, false), short = outlook(s.data, now, true);
	const compact = outlook(s.data, now, true, false);
	const wide = muted(`${link("Community forecast")} ${full}`);
	const line = (text: string) => muted(`${link("Forecast")} ${text}`);
	return [wide + attribution, line(short) + attribution, line(short), line(compact) + attribution, line(compact),
		line(site), line("/quota")];
}

function metadata(s: Snapshot, now: number) {
	const rows: string[] = [];
	if (s.attempt) rows.push(`Last request · ${reasons[s.attempt.reason]} · ${exact(s.attempt.at)}`);
	if (s.checkedAt !== undefined) {
		const change = s.changed === undefined ? "" : s.changed ? " · changed" : " · unchanged";
		rows.push(`Last read · ${exact(s.checkedAt)}${change}`);
	}
	if (s.problem?.status) rows.push(`Response status · HTTP ${s.problem.status}`);
	if (s.next) rows.push(`Next ${reasons[s.next.reason]} · ${exact(nextAt(s))}`);
	else if (!s.loading) rows.push("Automatic refresh paused");
	const manual = manualAt(s);
	if (!s.loading && manual > now) rows.push(`Manual retry after · ${exact(manual)}`);
	return rows;
}

export function detailRows(s: State, now: number) {
	const rows = [`Source · ${site} (community, unofficial)`];
	if (s.offline) return [...rows, "No queries in offline mode. Use an online session."];
	const f = s.data;
	if (f && !expired(s, now)) {
		const w = f.when;
		if (w && w.at <= now) rows.push("Last forecast window ended");
		else {
			if (w && f.promise) rows.push("Community signal: promise");
			if (w?.kind === "range") rows.push(`Forecast range · ${exact(w.start)} to ${exact(w.at)}`);
			else if (w) rows.push(`${w.kind === "deadline" ? "Forecast deadline" : "Forecast target"} · ${exact(w.at)}`);
			else rows.push(f.promise ? "Promise signal · no specific time" : "No specific time");
			if (f.commitmentScore !== undefined) rows.push(`Commitment score · ${f.commitmentScore}/100 (signal strength, not a probability)`);
		}
		if (odds(f)) rows.push(`Model probability · ${odds(f)}`);
	}
	rows.push("Global or added-storage reset forecast; not an OpenAI announcement or a guarantee for your plan.");
	if (f) {
		const age = f.invalidUpdate ? "invalid time" : f.partialAge ? "partially unknown" : f.updatedAt === undefined ? "unknown" : exact(f.updatedAt);
		rows.push(`Source updated · ${age}`);
	}
	return [...rows, ...metadata(s, now)];
}
