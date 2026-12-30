import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { interactive, online } from "./access.ts";
import { nextAt, type Snapshot } from "./policy.ts";
import { poll } from "./poll.ts";

export type State = Snapshot & { offline?: boolean };

// Network deadlines and purely visual transitions share a single one-shot alarm.
export function deadline(snapshot: Snapshot, now: number) {
	const when = snapshot.data?.when;
	const dates = [when?.at, when?.kind === "range" ? when.start : undefined];
	if (when && when.at > now) {
		const midnight = new Date(now);
		midnight.setHours(24, 0, 0, 0);
		dates.push(midnight.getTime());
	}
	return Math.min(nextAt(snapshot), ...[...dates, snapshot.staleAt].filter((at): at is number => at !== undefined && at > now));
}

export function monitor(ctx: ExtensionContext, render: () => void) {
	let offline = !online();
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let scheduled = Infinity;
	let offset = Date.now() - performance.now();
	const forecast = poll(changed);
	function state(): State { return { ...forecast.snapshot, offline }; }
	function retire() {
		clearTimeout(timer);
		timer = undefined;
		scheduled = Infinity;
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
		const at = deadline(forecast.snapshot, now);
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
		forecast.due(Date.now());
		changed();
	}
	return {
		state,
		start: tick,
		manual() { return allowed() ? forecast.refresh("manual") : "skip"; },
		stop() { stopped = true; retire(); },
	};
}
export type Monitor = ReturnType<typeof monitor>;
