// Deterministic extension entry point, not a terminal emulator. See tools/pi-tui.mjs for real Pi.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import { now, registry, sample } from "./fixtures.ts";

registerHooks({ resolve(specifier, context, next) {
	if (specifier !== "@earendil-works/pi-tui") return next(specifier, context);
	return { shortCircuit: true, url: new URL("tui-stub.mjs", import.meta.url).href };
} });
export const flush = () => setImmediate();

export function host(t, fetch = sample) {
	let time = now, shift = 0;
	const stats = { wakes: 0, renders: 0, calls: [], notifications: [] };
	const timers = new Set();
	const schedule = repeat => (call, ms) => {
		assert.ok(ms >= 1 && ms <= 2147483647);
		const id = { call, repeat, ms, at: time + ms, unref() { return id; } };
		timers.add(id);
		return id;
	};
	t.mock.method(Date, "now", () => time + shift);
	t.mock.method(performance, "now", () => time - now);
	for (const [name, repeat] of [["Timeout", false], ["Interval", true]]) {
		t.mock.method(globalThis, `set${name}`, schedule(repeat));
		t.mock.method(globalThis, `clear${name}`, id => timers.delete(id));
	}
	t.mock.method(globalThis, "fetch", async (url, init) => {
		stats.calls.push(url);
		return fetch === sample ? sample(url) : fetch(url, init);
	});
	const handlers = new Map(), listeners = new Set(), commands = new Map();
	const pi = {
		on: (name, handler) => { handlers.set(name, handler); return () => handlers.delete(name); },
		events: { on(name, handler) {
			assert.equal(name, "pi-gpt-accounts:changed");
			listeners.add(handler);
			return () => listeners.delete(handler);
		} },
		getCommands: () => [],
		registerCommand(name, command) { assert.ok(!commands.has(name)); commands.set(name, command); },
	};
	let widget, dialog;
	const tui = { requestRender: () => stats.renders++, terminal: { rows: 30 } };
	const theme = { fg: (_, text) => text, bold: text => text };
	const keys = { matches: (key, name) => key === name.split(".").at(-1), getKeys: name => [{
		cancel: "escape", confirm: "enter",
	}[name.split(".").at(-1)] ?? name.split(".").at(-1)] };
	const ctx = { mode: "tui", hasUI: true, model: { provider: "openai-codex" }, modelRegistry: { ...registry }, ui: {
		setWidget(key, make) { assert.equal(key, "pi-gpt-quota"); widget = make?.(tui, theme); },
		notify(text) { stats.notifications.push(text); },
		custom(make) { return new Promise(done => {
			dialog = make(tui, theme, keys, () => { dialog?.dispose?.(); dialog = undefined; done(); });
		}); },
	} };
	return {
		pi, ctx, timers, stats, listeners, commands, tui,
		jump: ms => { shift += ms; },
		widget: (width = 120) => widget?.render(width).join("\n"),
		dialog: (width = 90) => dialog?.render(width).join("\n"),
		key: (...events) => events.forEach(key => dialog.handleInput(key)),
		command: (args = "") => commands.get("quota").handler(args, ctx),
		emit: (name, event = {}) => handlers.get(name)?.(event, ctx),
		account: () => listeners.forEach(listener => listener(undefined)),
		async advance(ms) {
			const end = time + ms;
			await flush();
			while (true) {
				const next = [...timers].sort((a, b) => a.at - b.at)[0];
				if (!next || next.at > end) break;
				time = next.at;
				assert.ok(++stats.wakes < 5000, "timer storm");
				if (next.repeat) next.at += next.ms;
				else timers.delete(next);
				next.call();
				await flush();
			}
			time = end;
		},
	};
}
