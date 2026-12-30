// Windows ConPTY acceptance, Pi 1.12.0. No inherited profile, third-party extensions or external requests.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, parse } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { capture, screen } from "./capture.mjs";

const repo = dirname(dirname(import.meta.dirname)), cli = process.argv[2];
const shots = new Map();
const require = createRequire(import.meta.url);
const enter = "\r", down = "\x1b[B", esc = "\x1b";
let proc, exit, step = "preflight";
async function run() {
	assert.ok(process.platform === "win32" && isAbsolute(cli) && basename(cli) === "cli.js");
	const dist = basename(dirname(cli)) === "bundle" ? dirname(dirname(cli)) : dirname(cli);
	const pkg = JSON.parse(readFileSync(join(dist, "../package.json"), "utf8"));
	assert.ok(pkg.name === "@earendil-works/pi-coding-agent" && pkg.version === "1.12.0");
	mkdirSync(join(repo, "outputs"), { recursive: true });
	const root = mkdtempSync(join(repo, "outputs/quota-")), home = join(root, "home"), temp = join(root, "temp");
	const agent = join(home, "agent"), sessions = join(root, "sessions"), cwd = join(root, "project");
	for (const path of [agent, temp, sessions, cwd]) mkdirSync(path, { recursive: true });
	const system = process.env.SystemRoot;
	const env = {
		SystemRoot: system, WINDIR: system, SystemDrive: parse(system).root.slice(0, 2), ComSpec: join(system, "System32/cmd.exe"),
		PATH: [dirname(process.execPath), join(system, "System32"), system].join(";"), HOME: home, USERPROFILE: home,
		HOMEPATH: home.slice(2), HOMEDRIVE: home.slice(0, 2), APPDATA: home, LOCALAPPDATA: home, USERNAME: "demo",
		LOGONSERVER: "demo", USERDOMAIN: "demo", XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home,
		TMP: temp, TEMP: temp, TMPDIR: temp, NODE_V8_COVERAGE: "", GIT_CEILING_DIRECTORIES: root,
		PI_CODING_AGENT_DIR: agent, PI_CODING_AGENT_SESSION_DIR: sessions, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1",
		TERM: "xterm-256color", COLORTERM: "truecolor", PI_TRUE_COLOR: "1", PI_HYPERLINKS: "0",
	};
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "dark", quietStartup: true,
		enableAnalytics: false }));
	const events = join(root, "events");
	writeFileSync(events, "");
	const log = () => readFileSync(events, "utf8").trim().split("\n");
	const count = label => log().filter(s => s === label).length;
	const term = new (require("@xterm/headless").Terminal)({ cols: 112, rows: 30, allowProposedApi: true, scrollback: 0 });
	const pty = require("node-pty"), threads = require("node:worker_threads"), Worker = threads.Worker;
	try {
		threads.Worker = class extends Worker {
			constructor(file, opts) { super(file, { ...opts, env, execArgv: [], stdout: true, stderr: true }); }
		};
		proc = pty.spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import",
			pathToFileURL(join(import.meta.dirname, "isolate.mjs")).href, cli, "--offline", "--no-approve", "--no-session",
			"--no-context-files", "--no-skills", "--no-mcp", "--no-prompt-templates", "--no-themes", "--no-builtin-tools",
			"--no-extensions", "-e", join(import.meta.dirname, "session.mjs"), "-e", join(repo, "index.ts"),
			"--agent-dir", agent, "--session-dir", sessions],
			{ name: env.TERM, env, cwd, cols: term.cols, rows: term.rows, useConpty: true });
	} finally { threads.Worker = Worker; }
	proc.onExit(e => { exit = e; });
	proc.onData(data => term.write(data));
	const shows = re => screen(term).some(line => re.test(line));
	async function until(name, ready) {
		step = name;
		for (let i = 0; i < 220; i++) {
			assert.ok(!count("blocked") && !count("invalid"));
			if (ready()) return;
			if (exit) break;
			await wait(40);
		}
		throw new Error("Assertion failed");
	}
	async function keys(...parts) {
		for (const part of parts) { assert.ok(!exit); proc.write(part); await wait(part === esc ? 170 : 95); }
	}
	function shot(name, from, to) {
		if (process.argv.includes("--capture")) shots.set(name, capture(term, from, to));
	}
	const full = /^Community forecast by tomorrow 06:30 signal 84\/100 · codex-reset\.com$/;
	const rootMenu = /^Codex Reset · Local cache$/;
	const narrow = /^Forecast by tmrw 06:30$/;
	const limited = /^Forecast: Rate limited · codex-reset\.com$/;
	await until("initial widget", () => count("isolated") === 1 && count("startup") === 1 && shows(full));
	shot("widget", full);
	assert.equal(count("forecast"), 1);
	await keys("/advance-fixture");
	await until("widget below editor", () => {
		const lines = screen(term);
		const edit = lines.findIndex(row => row === "/advance-fixture");
		return edit >= 0 && lines.findIndex(row => full.test(row)) > edit;
	});
	await keys(enter);
	await until("synthetic activity", () => count("advanced") === 1);
	await keys("/quota refresh", enter);
	await until("root with arguments", () => shows(rootMenu) && shows(/^→ Community forecast.*OK$/) && shows(/^Refresh$/));
	assert.ok(!shows(/Personal quota|Both sources|Personal only|Community only/));
	shot("menu", rootMenu, /Esc Exit$/);
	await keys(enter);
	await until("cached forecast details", () => shows(/Source · codex-reset\.com/) && shows(/Commitment score/) && shows(/Model probability.*39%/));
	shot("forecast", /^Community forecast · OK$/, /Esc Back/);
	await keys(esc, esc);
	assert.equal(count("forecast"), 1);
	term.resize(32, 18); proc.resize(32, 18);
	await until("32-column widget", () => shows(narrow));
	shot("narrow", narrow);
	await keys("/quota", enter);
	await until("32-column root", () => shows(rootMenu) && shows(/^Refresh$/));
	await keys(enter);
	await until("32-column details", () => shows(/^Community forecast$/) && shows(/Source · codex-reset/));
	await keys(down, esc, down, enter);
	await until("32-column confirmation", () => shows(/^→ Refresh forecast$/));
	assert.equal(count("forecast"), 1);
	await keys(enter);
	await until("HTTP 429", () => count("forecast") === 2 && shows(/^Forecast: Rate limited$/));
	await keys(enter);
	await until("manual retry blocked", () => shows(/cooling down/));
	assert.equal(count("forecast"), 2);
	await keys(esc, esc);
	term.resize(80, 28); proc.resize(80, 28);
	await until("80-column failure with attribution", () => shows(limited));
	shot("limited", limited);
	await keys("/quota", enter, enter);
	await until("HTTP status details", () => shows(/Response status · HTTP 429/) && shows(/Manual retry after/));
	await keys(esc, esc, "/reload", enter);
	await until("reload", () => count("shutdown-reload") === 1 && count("reload") === 1 && shows(full));
	assert.equal(count("forecast"), 3);
	await keys("/new", enter);
	await until("new session", () => count("shutdown-new") === 1 && count("new") === 1);
	await keys("/quota", enter);
	await until("offline root", () => shows(/^Codex Reset · Offline$/) && shows(/Community forecast.*Offline/));
	assert.ok(!shows(full));
	await keys(down, enter, enter);
	await until("offline confirmation disabled", () => shows(/Offline mode: cannot refresh/));
	await keys(esc, esc, "\x04");
	await until("quit", () => !!exit);
	assert.equal(exit.exitCode, 0);
	assert.equal(count("shutdown-quit"), 1);
	assert.equal(count("forecast"), 3);
	for (const [name, image] of shots) writeFileSync(join(repo, "asserts", `${name}.png`), image);
	term.dispose();
	console.log(`Pi 1.12.0 ConPTY passed: 112/32/80 columns, 3 forecast requests, no unexpected I/O, ${shots.size} captures.`);
}
try { await run(); }
catch {
	console.error(`Pi TUI failed at ${step}`);
	if (proc && !exit && proc.pid > 0) { try { process.kill(proc.pid); } catch {} }
	process.exit(1);
}
process.exit(0);
