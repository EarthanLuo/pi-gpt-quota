import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { interactive, online } from "./access.ts";
import { community, nextAt, personal, type Snapshot } from "./policy.ts";
import { poll } from "./poll.ts";
import { loadForecast, loadQuota } from "./sources.ts";
import type { Forecast, QuotaWindow } from "./data.ts";

export type Target = "quota" | "forecast" | "both";
export interface State {
	quota: Snapshot<QuotaWindow[]>;
	forecast: Snapshot<Forecast>;
	accountMenu?: boolean;
	offline?: boolean;
}

// Network deadlines and purely visual transitions share a single one-shot alarm.
export function deadline({ quota, forecast }: State, now: number) {
	const times = [nextAt(quota), nextAt(forecast)];
	const when = forecast.data?.when;
	const dates = [...(quota.data ?? []).map(w => w.resetAt), when?.at, when?.kind === "range" ? when.start : undefined];
	if (dates.some(at => at !== undefined && at > now)) {
		const midnight = new Date(now);
		midnight.setHours(24, 0, 0, 0);
		dates.push(midnight.getTime());
	}
	for (const at of [...dates, quota.staleAt, forecast.staleAt]) if (at !== undefined && at > now) times.push(at);
	return Math.min(...times);
}

export function monitor(ctx: ExtensionContext, accountMenu: boolean, render: () => void) {
	let offline = !online();
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let scheduled = Infinity;
	let offset = Date.now() - performance.now();
	let configured = false;
	function storedLogin() {
		try {
			const status = ctx.modelRegistry.getProviderAuthStatus("openai-codex");
			return status.configured && status.source === "stored";
		} catch { return false; }
	}
	const quota = poll(personal, (signal, bind) => {
		configured = storedLogin();
		return loadQuota(ctx.modelRegistry, signal, bind);
	}, changed);
	const forecast = poll(community, loadForecast, changed);
	function state(): State {
		return { quota: quota.snapshot, forecast: forecast.snapshot, accountMenu, offline };
	}
	function retire() {
		clearTimeout(timer);
		timer = undefined;
		scheduled = Infinity;
		quota.stop();
		forecast.stop();
	}
	function allowed() {
		if (stopped || offline) return false;
		if (interactive(ctx) && online()) return true;
		offline = true;
		retire();
		render();
		return false;
	}
	function changed() {
		if (!allowed()) return;
		const now = Date.now();
		const at = deadline(state(), now);
		const current = now - performance.now();
		if (at !== scheduled || Math.abs(current - offset) >= 1000) {
			offset = current;
			clearTimeout(timer);
			scheduled = at;
			if (Number.isFinite(at)) timer = setTimeout(tick, Math.max(1, Math.min(2_147_483_647, at - now))).unref();
		}
		render();
	}
	function tick() {
		scheduled = Infinity;
		if (!allowed()) return;
		const now = Date.now();
		quota.due(now);
		forecast.due(now);
		changed();
	}
	return {
		state,
		start: tick,
		accountChanged() { if (allowed()) quota.reset(); },
		settled() {
			if (!allowed()) return;
			// Native login need not emit the companion event. Probe cached availability only on a Codex settle.
			if (quota.snapshot.problem?.code === "login" && !configured && storedLogin()) quota.reset();
			else quota.refresh("settled");
		},
		manual(target: Target) {
			if (!allowed()) return [];
			const results: { name: string; result: ReturnType<typeof quota.refresh> }[] = [];
			if (target !== "forecast") results.push({ name: "Personal", result: quota.refresh("manual") });
			if (target !== "quota") results.push({ name: "Community", result: forecast.refresh("manual") });
			return results;
		},
		stop() { stopped = true; retire(); },
	};
}
export type Monitor = ReturnType<typeof monitor>;
