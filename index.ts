import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { poll } from "./src/poll.ts";
import { FORECAST_SITE, loadForecast, loadQuota } from "./src/sources.ts";
import { details, statusLines } from "./src/view.ts";

const KEY = "pi-gpt-quota";
const MINUTE = 60_000;

function start(ctx: ExtensionContext, accountMenu: boolean) {
	const controller = new AbortController();
	const { signal } = controller;
	let redraw: () => void = () => {};
	const quota = poll({
		load: signal => loadQuota(ctx.modelRegistry, signal),
		minGap: 15_000,
		interval: 3 * MINUTE,
		expires: windows => windows.map(w => w.resetAt),
	}, signal, () => redraw());
	const forecast = poll({
		load: loadForecast,
		minGap: MINUTE,
		interval: 5 * MINUTE,
		expires: f => [f.when?.at],
	}, signal, () => redraw());
	const state = () => ({ quota: quota.snapshot, forecast: forecast.snapshot, accountMenu });

	ctx.ui.setWidget(KEY, (tui, theme) => {
		const link = (text: string) => getCapabilities().hyperlinks ? hyperlink(text, FORECAST_SITE) : text;
		let cached: string[] | undefined;
		let columns = 0;
		const invalidate = () => { cached = undefined; };
		redraw = () => { invalidate(); tui.requestRender(); };
		return {
			invalidate,
			render(width) {
				if (cached && columns === width) return cached;
				columns = width;
				const choices = statusLines(state(), Date.now(), theme, link);
				const line = choices.find(text => visibleWidth(text) + 1 <= width) ?? choices.at(-1)!;
				cached = [truncateToWidth(` ${line}`, width)];
				return cached;
			},
		};
	}, { placement: "belowEditor" });

	function tick() {
		void quota.refresh();
		void forecast.refresh();
		redraw(); // Also retire elapsed reset times and update date labels across midnight.
	}
	tick();
	const timer = setInterval(tick, 15_000);
	timer.unref();
	return {
		accountChanged() { void quota.reset(); },
		settled() { void quota.refresh(true); },
		async show() {
			await Promise.all([quota.refresh(true), forecast.refresh(true)]);
			if (!signal.aborted) ctx.ui.notify(details(state(), Date.now()), "info");
		},
		stop() {
			controller.abort();
			clearInterval(timer);
			ctx.ui.setWidget(KEY, undefined);
		},
	};
}

export default function gptQuota(pi: ExtensionAPI) {
	let active: ReturnType<typeof start> | undefined;
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || /^(1|true|yes|on)$/i.test(process.env.PI_OFFLINE ?? "")) return;
		active = start(ctx, pi.getCommands().some(c => c.source === "extension" && c.name === "gpt"));
	});
	pi.events.on("pi-gpt-accounts:changed", () => active?.accountChanged());
	pi.on("agent_settled", () => active?.settled());
	pi.on("session_shutdown", () => {
		active?.stop();
		active = undefined;
	});
	pi.registerCommand("quota", {
		description: "刷新并查看 GPT 套餐剩余额度、重置时间和 Codex Reset 预测",
		async handler(_args, ctx) {
			if (active) await active.show();
			else if (ctx.mode === "tui") ctx.ui.notify("离线模式下不查询额度和预测。", "info");
		},
	});
}
