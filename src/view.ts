import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Forecast, QuotaWindow } from "./data.ts";
import type { Snapshot } from "./poll.ts";
import { FORECAST_SITE, LOGIN } from "./sources.ts";

export interface State {
	accountMenu?: boolean;
	quota: Snapshot<QuotaWindow[]>;
	forecast: Snapshot<Forecast>;
}

const forecastHost = new URL(FORECAST_SITE).hostname;
const pad = (n: number) => String(n).padStart(2, "0");
function clock(time: number) {
	const d = new Date(time);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function exactTime(time: number) {
	const d = new Date(time);
	const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	return `${date} ${clock(time)}:${pad(d.getSeconds())}`;
}
function dateTime(time: number, now: number, short = false) {
	const d = new Date(time);
	const today = new Date(now);
	if (d.toDateString() === today.toDateString()) return clock(time);
	today.setDate(today.getDate() + 1);
	if (d.toDateString() === today.toDateString()) return (short ? "明" : "明天 ") + clock(time);
	return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${clock(time)}`;
}
function duration(seconds: number) {
	if (seconds === 604800) return "周";
	if (seconds % 86400 === 0) return `${seconds / 86400}天`;
	if (seconds % 3600 === 0) return `${seconds / 3600}h`;
	return seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
}
function remaining(w: QuotaWindow, now: number) {
	if (w.resetAt && w.resetAt <= now) return "待更新";
	if (w.remaining > 0 && w.remaining < 1) return "<1%";
	return `${Math.round(w.remaining)}%`;
}
function odds(f: Forecast) {
	return [f.p24 !== undefined && `24h ${f.p24}%`, f.p48 !== undefined && `48h ${f.p48}%`]
		.filter(Boolean).join(" / ");
}
function announcement(f: Forecast, now: number, short: boolean) {
	const w = f.when;
	if (w && w.at <= now) return;
	if (!w && f.commitmentScore === undefined) return;
	let label = w ? dateTime(w.at, now, short) : "已承诺";
	if (w?.kind === "deadline") label += short ? "前" : " 前";
	if (w?.kind === "range" && w.start) {
		const start = w.start <= now ? "现在" : dateTime(w.start, now, short);
		const sameDay = new Date(w.start).toDateString() === new Date(w.at).toDateString();
		label = `${start}–${sameDay ? clock(w.at) : label}`;
	}
	if (f.commitmentScore === undefined) return label;
	return short ? `${label} ${f.commitmentScore}%` : `${label} (${f.commitmentScore}%)`;
}

export function statusLines(state: State, now: number, theme: Pick<Theme, "fg">, link: (text: string) => string) {
	const { quota, forecast } = state;
	const dim = (text: string) => theme.fg("dim", text);
	const muted = (text: string) => theme.fg("muted", text);
	const dot = dim("  ·  ");
	const windows = (short: boolean) => quota.data?.map(w => {
		const label = duration(w.seconds);
		const amount = remaining(w, now);
		const color = w.remaining === 0 ? "error" : w.remaining <= 10 ? "warning" : "accent";
		const reset = w.resetAt && w.resetAt > now ? dateTime(w.resetAt, now, short) : "";
		return muted(short ? `${label} ` : `${label}${label === "周" ? "" : " "}剩余 `)
			+ (amount === "待更新" ? dim(amount) : theme.fg(color, amount))
			+ (reset ? dim(short ? ` ↻${reset}` : ` ↻ ${reset}`) : "");
	}).join(short ? "  " : dot) ?? dim(quota.error === LOGIN ? (state.accountMenu ? "/gpt" : LOGIN) : quota.error ? "额度 —" : "…");
	const outlook = (short: boolean) => {
		if (!forecast.data) return muted(`预测 ${forecast.error ? "—" : "…"}`);
		const text = announcement(forecast.data, now, short) || odds(forecast.data) || "待更新";
		return muted(`${link("预测")} ${text}`) + dim(` ${link(forecastHost)}`);
	};
	const label = muted("GPT");
	const full = `${label}  ${windows(false)}`;
	const compact = `${label} ${windows(true)}`;
	const amounts = quota.data?.map(w => `${duration(w.seconds)} ${remaining(w, now)}`).join("  ");
	return [full + dot + outlook(false), compact + dim(" · ") + outlook(true), full, compact,
		amounts ? `${label} ${muted(amounts)}` : compact];
}

export function details({ quota, forecast, accountMenu }: State, now: number) {
	const checked = (time?: number) => time ? ` · ${dateTime(time, now)} 更新` : "";
	const rows = [`ChatGPT 套餐 · openai-codex${checked(quota.checkedAt)}`];
	if (quota.data) {
		for (const w of quota.data) {
			const reset = w.resetAt && w.resetAt > now ? ` · ${exactTime(w.resetAt)} 重置` : "";
			rows.push(`${duration(w.seconds)}额度 · 剩余 ${remaining(w, now)}${reset}`);
		}
	} else if (quota.error === LOGIN && accountMenu) {
		rows.push("请用 /gpt 重新授权或添加账号。直接 /login 会替换当前授权。");
	} else rows.push(quota.error ?? "查询中…");
	const f = forecast.data;
	rows.push(`额外重置预测 · ${FORECAST_SITE}${checked(f?.updatedAt ?? forecast.checkedAt)}`);
	if (f) {
		const signal = announcement(f, now, false);
		const model = odds(f);
		rows.push([signal, (!signal || !f.when) && "暂无明确时间", model && `模型概率 ${model}`].filter(Boolean).join(" · "));
		rows.push("预测指全局重置或新增存储重置，不保证个人额度恢复。时间均为本地时间。");
	} else rows.push(forecast.error ?? "查询中…");
	return rows.join("\n");
}
