// Windows ConPTY acceptance, Pi 1.12.0. No inherited profile, third-party extensions or external requests.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, parse } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { credential, provider } from "../fixtures.ts";
import { capture, screen } from "./capture.mjs";

const repo = dirname(dirname(import.meta.dirname)), cli = process.argv[2];
const baseline = process.argv.includes("--before"), shots = new Map();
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
		defaultProvider: provider, defaultModel: "gpt-5.6-luna", enableAnalytics: false }));
	writeFileSync(join(agent, "auth.json"), JSON.stringify({ [provider]: credential() }));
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
			"--no-extensions", "-e", join(import.meta.dirname, "session.mjs"), "-e", join(baseline ? join(repo, "outputs/baseline") : repo, "index.ts"),
			"--agent-dir", agent, "--session-dir", sessions, "--model", `${provider}/gpt-5.6-luna`],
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
		console.error("Visible markers", ["GPT", "8%", "68%", "Forecast", "Loading", "Rate limited", "Login required", "Timed out", "Offline", "failed", "unavailable", "Expired", "OK", "Reloaded"].filter(marker => shows(new RegExp(marker))));
		console.error("Observed counts", ["isolated", "startup", "quota", "forecast", "advanced", "reload"].map(count));
		throw new Error("Assertion failed");
	}
	async function keys(...parts) {
		for (const part of parts) { assert.ok(!exit); proc.write(part); await wait(part === esc ? 170 : 95); }
	}
	function shot(name, from, to) {
		if (process.argv.includes("--capture")) shots.set(name, capture(term, from, to));
	}
	const full = /^GPT.*8%.*68%.*06:30.*84/;
	await until("initial widget", () => count("isolated") && count("startup") && shows(full));
	shot(baseline ? "before" : "widget", full);
	if (!baseline) {
		await keys("/advance-fixture", enter);
		await until("time change", () => count("advanced"));
		await keys("/quota refresh", enter);
		const menu = /^GPT Quota/;
		await until("root", () => shows(menu) && shows(/Refresh/));
		shot("menu", menu, /Exit/);
		await keys(enter);
		await until("personal cache", () => shows(/openai-codex/) && shows(/2031-01-04/));
		await keys(esc, down, enter);
		await until("community cache", () => shows(/Commitment score/) && shows(/Model probability/) && shows(/39%/));
		shot("forecast", /^Community forecast/, /Esc Back/);
		await keys(esc, esc);
		term.resize(32, 18); proc.resize(32, 18);
		await until("narrow widget", () => shows(/^GPT.*8%.*68%$/));
		shot("narrow", /^GPT.*8%.*68%$/);
		await keys("/quota", enter);
		await until("narrow menu", () => shows(menu) && shows(/Refresh/));
		await keys(down, down, enter);
		await until("refresh targets", () => shows(/Personal only/));
		assert.equal(count("quota") + count("forecast"), 2);
		await keys(enter);
		await until("rate limit", () => shows(/^GPT.*Rate limited/));
		await keys(esc, esc);
		assert.equal(count("quota"), 2);
		assert.equal(count("forecast"), 1);
		term.resize(80, 28); proc.resize(80, 28);
		await until("independent forecast", () => shows(/^GPT.*Rate limited.*Forecast/));
		shot("limited", /^GPT.*Rate limited.*Forecast/);
		await keys("/reload", enter);
		await until("reload", () => count("shutdown-reload") === 1 && count("reload") === 1 && shows(/^GPT.*8%.*68%/));
		assert.equal(count("quota"), 3);
		assert.equal(count("forecast"), 2);
		await keys("/new", enter);
		await until("new session", () => count("shutdown-new") === 1 && count("new") === 1);
		await keys("/quota", enter);
		await until("offline menu", () => shows(menu) && shows(/offline/i));
		await keys(esc);
	}
	await keys("\x04");
	await until("quit", () => !!exit);
	assert.equal(exit.exitCode, 0);
	assert.equal(count("shutdown-quit"), 1);
	assert.equal(count("quota") + count("forecast"), baseline ? 2 : 5);
	for (const [name, image] of shots) {
		mkdirSync(join(repo, "asserts"), { recursive: true });
		writeFileSync(join(repo, "asserts", `${name}.png`), image);
	}
	term.dispose();
	console.log("Pi 1.12.0 ConPTY OK:", log().join(", "), "captures:", shots.size);
}
try { await run(); }
catch {
	console.error(`Pi TUI failed at ${step}`);
	if (proc && !exit && proc.pid > 0) { try { process.kill(proc.pid); } catch {} }
	process.exit(1);
}
process.exit(0);
