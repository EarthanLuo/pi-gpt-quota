import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities, hyperlink, visibleWidth } from "@earendil-works/pi-tui";
import { child, interactive, online } from "./src/access.ts";
import { menu } from "./src/menu.ts";
import { monitor } from "./src/monitor.ts";
import { FORECAST_SITE } from "./src/sources.ts";
import { statusLines } from "./src/view.ts";

const KEY = "pi-gpt-quota";

// A host teardown or broken renderer must not strand the other resources or reject a background job.
function bestEffort(effect?: () => void) {
	try { effect?.(); } catch { /* The UI may already be gone. */ }
}

function start(ctx: ExtensionContext) {
	let redraw: (() => void) | undefined;
	const forecast = monitor(ctx, () => { bestEffort(redraw); bestEffort(dialog.update); });
	const dialog = menu(ctx, forecast);
	const mounted = online();
	function stop() {
		forecast.stop();
		bestEffort(dialog.stop);
		redraw = undefined;
		if (mounted) bestEffort(() => ctx.ui.setWidget(KEY, undefined));
	}
	function mount() {
		ctx.ui.setWidget(KEY, (tui, theme) => {
			const link = (text: string) => getCapabilities().hyperlinks ? hyperlink(text, FORECAST_SITE) : text;
			let cached: string[] | undefined;
			let columns = 0;
			function line(width: number) {
				const choices = statusLines(forecast.state(), Date.now(), theme, link);
				const best = choices.find(text => visibleWidth(text) + 1 <= width);
				return best ? ` ${best}` : width >= 6 ? "/quota" : width ? "…" : "";
			}
			redraw = () => {
				if (!cached) return; // Pi will draw the initial or invalidated frame.
				const text = line(columns);
				if (cached[0] === text) return;
				cached = [text];
				tui.requestRender();
			};
			return {
				invalidate() { cached = undefined; },
				render(width) {
					if (cached && columns === width) return cached;
					columns = width;
					return cached = [line(width)];
				},
			};
		}, { placement: "belowEditor" });
		forecast.start();
	}
	try { if (mounted) mount(); }
	catch {
		stop();
		throw new Error("Unable to start the community forecast widget.");
	}
	return { open: dialog.open, stop };
}

export default function gptQuota(pi: ExtensionAPI) {
	if (child()) return;
	let active: ReturnType<typeof start> | undefined;
	function stop() {
		const old = active;
		active = undefined;
		old?.stop();
	}
	pi.on("session_start", (_event, ctx) => {
		stop();
		if (interactive(ctx)) active = start(ctx);
	});
	pi.on("session_shutdown", stop);
	pi.registerCommand("quota", {
		description: "View the cached community forecast or request a refresh",
		async handler(_args, ctx) {
			if (interactive(ctx)) await active?.open();
		},
	});
}
