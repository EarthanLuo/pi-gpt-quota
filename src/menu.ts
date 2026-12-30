import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Monitor, Target } from "./monitor.ts";
import { detailRows, status } from "./view.ts";

const pages = ["quota", "forecast", "refresh"] as const;
const titles = { root: "GPT Quota", quota: "Personal quota", forecast: "Community forecast", refresh: "Refresh" };
const targets: Target[] = ["quota", "forecast", "both"];
const outcomes = { started: "started", joined: "joined", scheduled: "scheduled", cooldown: "cooling down", skip: "not started" };

// Keep one live screen, not a chain of stale prompts retaining the previous account's balance.
export function menu(ctx: ExtensionContext, monitor: Monitor) {
	let refresh: (() => void) | undefined;
	let close: (() => void) | undefined;
	let retired = false;
	async function open() {
		if (retired || close) return;
		await ctx.ui.custom<void>((tui, theme, keys, done) => {
			let page: keyof typeof titles = "root";
			let selected = 0, target = 0, scroll = 0, limit = 0;
			let notice = "";
			let disposed = false;
			let tooSmall = false;
			refresh = () => tui.requestRender();
			close = () => { if (!disposed) done(); };
			const back = () => {
				if (page === "root") return close?.();
				page = "root";
				notice = "";
				scroll = target = 0;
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
						else if (page === "refresh") target = (target + move + targets.length) % targets.length;
						else scroll = Math.max(0, Math.min(limit, scroll + move));
					} else if (keys.matches(input, "tui.select.confirm")) {
						if (page === "root") page = pages[selected];
						else if (page === "refresh") {
							const result = monitor.manual(targets[target]).map(x => `${x.name}: ${outcomes[x.result]}`).join(" · ");
							notice = `Last action ${new Date(Date.now()).toTimeString().slice(0, 8)} · ${result}`;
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
					const size = Math.max(2, width - 2);
					const rows: string[] = [];
					const choice = (text: string, current: boolean) => {
						const [name, info] = text.split("  ·  ");
						const item = width < 42 ? name : text;
						rows.push(current ? theme.fg("accent", `→ ${item}`) : `  ${item}`);
						if (width < 42 && info && current) rows.push(theme.fg("muted", `  ${info}`));
					};
					const view = (key: "quota" | "forecast") => status(state, key, now);
					let title: string = titles[page];
					const move = `${hint("up")}${hint("down")}`;
					const cancel = `${hint("cancel")} ${page === "root" ? "Exit" : "Back"}`;
					let help = width < 46 ? cancel : `${move} Select  ${hint("confirm")} Confirm  ${cancel}`;
					if (page === "root") {
						title += state.offline ? " · offline" : " · Local cache";
						choice(`Personal quota  ·  ${view("quota")}`, selected === 0);
						choice(`Community forecast  ·  ${view("forecast")}`, selected === 1);
						choice("Refresh", selected === 2);
					} else if (page === "refresh") {
						if (state.offline) { rows.push("Offline mode: cannot refresh."); help = cancel; }
						else {
							choice(`Personal only  ·  ${view("quota")}`, target === 0);
							choice(`Community only  ·  ${view("forecast")}`, target === 1);
							choice("Both sources", target === 2);
							if (notice) rows.push(...wrapTextWithAnsi(notice, size));
							rows.push(theme.fg("muted", "Back does not stop refreshes"));
						}
					} else {
						title += ` · ${view(page)}`;
						const lines = detailRows(state, page, now).flatMap(row => wrapTextWithAnsi(row, size));
						const height = Math.max(1, tui.terminal.rows - 11);
						limit = Math.max(0, lines.length - height);
						scroll = Math.min(scroll, limit);
						rows.push(...lines.slice(scroll, scroll + height));
						help = width < 46 ? cancel : cancel + (limit ? `  ${move} ${scroll + 1}/${limit + 1}` : "");
					}
					return [theme.fg("accent", title), ...rows, theme.fg("muted", help)].map(text => truncateToWidth(` ${text}`, width));
				},
			};
		}, { blocked: { kind: "question", message: "GPT Quota" } });
	}
	return {
		open,
		update() { refresh?.(); },
		stop() { retired = true; close?.(); },
	};
}
