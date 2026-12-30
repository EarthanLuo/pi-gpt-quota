import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Monitor } from "./monitor.ts";
import { detailRows, status } from "./view.ts";

const pages = ["forecast", "refresh"] as const;
const titles = { root: "Codex Reset", forecast: "Community forecast", refresh: "Refresh" };
const outcomes = { started: "started", joined: "already running", cooldown: "cooling down", skip: "not started" };

// Keep details live without turning browsing into a refresh trigger.
export function menu(ctx: ExtensionContext, monitor: Monitor) {
	let refresh: (() => void) | undefined;
	let close: (() => void) | undefined;
	let retired = false;
	async function open() {
		if (retired || close) return;
		await ctx.ui.custom<void>((tui, theme, keys, done) => {
			let page: keyof typeof titles = "root";
			let selected = 0, scroll = 0, limit = 0;
			let notice = "";
			let disposed = false;
			let tooSmall = false;
			refresh = () => tui.requestRender();
			close = () => { if (!disposed) done(); };
			const back = () => {
				if (page === "root") return close?.();
				page = "root";
				notice = "";
				scroll = 0;
			};
			const hint = (id: "confirm" | "cancel" | "up" | "down") => {
				const key = keys.getKeys(`tui.select.${id}`)[0];
				return key === "escape" ? "Esc" : key === "enter" ? "Enter" : key === "up" ? "↑" : key === "down" ? "↓" : key ?? "";
			};
			return {
				invalidate() {},
				dispose() { disposed = true; refresh = close = undefined; },
				handleInput(input) {
					if (retired || disposed) return;
					const move = keys.matches(input, "tui.select.up") ? -1 : keys.matches(input, "tui.select.down") ? 1 : 0;
					if (keys.matches(input, "tui.select.cancel")) back();
					else if (tooSmall || (page === "refresh" && monitor.state().offline)) return;
					else if (move) {
						if (page === "root") selected = (selected + move + pages.length) % pages.length;
						else if (page === "forecast") scroll = Math.max(0, Math.min(limit, scroll + move));
						else return;
					} else if (keys.matches(input, "tui.select.confirm")) {
						if (page === "root") page = pages[selected];
						else if (page === "refresh") {
							const result = outcomes[monitor.manual()];
							notice = `Last action · ${result}`;
						} else back();
					} else return;
					refresh?.();
				},
				render(width) {
					if (retired || disposed) return [];
					tooSmall = width < 22 || tui.terminal.rows < 10;
					if (tooSmall) {
						if (width < 1) return [];
						const cancel = hint("cancel");
						return [truncateToWidth(width < 8 ? cancel : `${cancel} Back`, width)];
					}
					const state = monitor.state(), now = Date.now();
					const current = status(state, now);
					const size = width - 2;
					const rows: string[] = [];
					const choice = (name: string, active: boolean, info?: string) => {
						const item = width >= 42 && info ? `${name}  ·  ${info}` : name;
						rows.push(active ? theme.fg("accent", `→ ${item}`) : `  ${item}`);
						if (width < 42 && info && active) rows.push(theme.fg("muted", `  ${info}`));
					};
					let title: string = titles[page];
					const move = `${hint("up")}${hint("down")}`;
					const cancel = `${hint("cancel")} ${page === "root" ? "Exit" : "Back"}`;
					const confirm = `${hint("confirm")} Confirm`;
					let help = width < 46 ? cancel : `${move} Select  ${confirm}  ${cancel}`;
					if (page === "root") {
						title += state.offline ? " · Offline" : " · Local cache";
						choice(titles.forecast, selected === 0, current);
						choice(titles.refresh, selected === 1);
					} else if (page === "refresh") {
						if (state.offline) {
							rows.push(...wrapTextWithAnsi("Offline mode: cannot refresh.", size));
							help = cancel;
						} else {
							choice("Refresh forecast", true, current);
							if (notice) rows.push(...wrapTextWithAnsi(notice, size));
							if (width >= 32) rows.push(theme.fg("muted", "Back does not stop refreshes"));
							help = width < 28 ? `${hint("confirm")} Refresh  ${hint("cancel")}` : `${confirm}  ${cancel}`;
						}
					} else {
						if (width >= 42) title += ` · ${current}`;
						const lines = (width < 42 ? [current, ...detailRows(state, now)] : detailRows(state, now))
							.flatMap(row => wrapTextWithAnsi(row, size));
						const height = Math.max(1, tui.terminal.rows - 11);
						limit = Math.max(0, lines.length - height);
						scroll = Math.min(scroll, limit);
						rows.push(...lines.slice(scroll, scroll + height));
						help = cancel + (limit ? `  ${move} ${scroll + 1}/${limit + 1}` : "");
					}
					return [theme.fg("accent", title), ...rows, theme.fg("muted", help)].map(text => truncateToWidth(` ${text}`, width));
				},
			};
		}, { blocked: { kind: "question", message: titles.root } });
	}
	return {
		open,
		update() { refresh?.(); },
		stop() { retired = true; close?.(); },
	};
}
