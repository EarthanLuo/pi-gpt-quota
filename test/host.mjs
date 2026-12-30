// Deterministic extension entry point, not a terminal emulator. See tools/pi-tui.mjs for real Pi.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import { now, outlook, sample } from "./fixtures.ts";
import { authFileAccesses } from "./offline.mjs";

registerHooks({ resolve(specifier, context, next) {
	if (specifier !== "@earendil-works/pi-tui") return next(specifier, context);
	return { shortCircuit: true, url: new URL("tui-stub.mjs", import.meta.url).href };
} });
export const flush = () => setImmediate();

export function host(t, fetch = sample) {
	let time = now, shift = 0;
	const stats = { wakes: 0, renders: 0, calls: [], forbidden: [] };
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
		if (url !== outlook) forbidden("request destination");
		return fetch(url, init);
	});
	const handlers = new Map(), listeners = new Set(), commands = new Map();
	function forbidden(name) {
		stats.forbidden.push(name);
		throw new Error("Unexpected host access");
	}
	let account;
	const pi = {
		on: (name, handler) => { handlers.set(name, handler); return () => handlers.delete(name); },
		events: { on(_name, handler) {
			listeners.add(handler); // External stimulus only; any subscription is a regression.
			return forbidden("event bus");
		} },
		getCommands() { return forbidden("command discovery"); },
		registerCommand(name, command) { assert.ok(!commands.has(name)); commands.set(name, command); },
	};
	const before = authFileAccesses;
	function assertIsolated() {
		assert.deepEqual(stats.forbidden, []);
		assert.equal(authFileAccesses, before);
	}
	t.after?.(assertIsolated);
	let widget, dialog;
	const tui = { requestRender: () => stats.renders++, terminal: { rows: 30 } };
	const theme = { fg: (_, text) => text, bold: text => text };
	const keys = { matches: (key, name) => key === name.split(".").at(-1), getKeys: name => [{
		cancel: "escape", confirm: "enter",
	}[name.split(".").at(-1)] ?? name.split(".").at(-1)] };
	const ctx = { mode: "tui", hasUI: true, get model() { return forbidden("model"); },
		get modelRegistry() { return forbidden("registry"); }, get authStorage() { return forbidden("auth"); }, ui: {
		setWidget(key, make, options) {
			assert.equal(key, "pi-gpt-quota");
			if (make) assert.deepEqual(options, { placement: "belowEditor" });
			widget = make?.(tui, theme);
		},
		custom(make) { return new Promise(done => {
			dialog = make(tui, theme, keys, () => { dialog?.dispose?.(); dialog = undefined; done(); });
		}); },
	} };
	return {
		pi, ctx, timers, stats, listeners, handlers, commands, tui, assertIsolated,
		jump: ms => { shift += ms; },
		widget: (width = 120) => widget?.render(width).join("\n"),
		dialog: (width = 90) => dialog?.render(width).join("\n"),
		key: (...events) => events.forEach(key => dialog.handleInput(key)),
		command: (args = "") => commands.get("quota").handler(args, ctx),
		emit: (name, event = {}) => handlers.get(name)?.(event, ctx),
		switchAccount(id) { account = id; listeners.forEach(listener => listener(undefined)); },
		get account() { return account; },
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
