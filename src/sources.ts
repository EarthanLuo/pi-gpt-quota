import { createHash } from "node:crypto";
import { once } from "node:events";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { online } from "./access.ts";
import { parseForecast, parseQuota } from "./data.ts";

const CODEX = "openai-codex";
const CODEX_BASE = "https://chatgpt.com/backend-api";
const MAX_BODY = 256 * 1024;
export const FORECAST_SITE = "https://codex-reset.com/";
export const LOGIN = "/login openai-codex";

export type Failure = "login" | "unsupported" | "offline" | "timeout" | "network" | "invalid" | "changed" | "rate" | "service" | "http" | "empty";

// Only these fixed codes and numeric HTTP metadata may cross the transport boundary.
export class SourceError extends Error {
	code: Failure;
	retryAt: number;
	status?: number;
	absolute: boolean;
	constructor(code: Failure, retryAt = 0, status?: number, absolute = false) {
		super(code);
		this.name = "SourceError";
		this.code = code;
		this.retryAt = retryAt;
		this.absolute = absolute;
		if (status !== undefined) this.status = status;
	}
}

function checkSignal(signal: AbortSignal) {
	if (!signal.aborted) return;
	const reason = signal.reason;
	const timeout = reason instanceof SourceError ? reason.code === "timeout" :
		reason instanceof Error && reason.name === "TimeoutError";
	throw new SourceError(timeout ? "timeout" : "network");
}

function checkAccess(signal: AbortSignal) {
	checkSignal(signal);
	if (!online()) throw new SourceError("offline");
}

function retryTime(header: string | null): number {
	let value = header?.trim();
	if (!value) return 0;
	if (/^\d+$/.test(value)) {
		const at = Date.now() + Number(value) * 1000;
		// An unrepresentable delay must not turn into an immediate retry.
		return Number.isSafeInteger(at) ? at : Infinity;
	}
	const rfc850 = /^([a-z]+, \d\d-[a-z]{3}-)(\d\d)( \d\d:\d\d:\d\d GMT)$/i.exec(value);
	if (rfc850) {
		const horizon = new Date(Date.now());
		horizon.setUTCFullYear(horizon.getUTCFullYear() + 50);
		let year = Math.floor(horizon.getUTCFullYear() / 100) * 100 + Number(rfc850[2]);
		if (Date.parse(`${rfc850[1]}${year}${rfc850[3]}`) > horizon.getTime()) year -= 100;
		value = `${rfc850[1]}${year}${rfc850[3]}`;
	} else if (/^[a-z]{3} [a-z]{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/i.test(value)) {
		value += " GMT"; // The obsolete asctime format has an implicit GMT zone.
	} else if (!/^[a-z]{3}, \d\d [a-z]{3} \d{4} \d\d:\d\d:\d\d GMT$/i.test(value)) {
		return 0;
	}
	const at = Date.parse(value);
	return Number.isFinite(at) ? at : 0;
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
	const body = response.body;
	if (Number(response.headers.get("content-length")) > MAX_BODY) {
		void body?.cancel().catch(() => {});
		throw new SourceError("invalid");
	}
	if (!body) throw new SourceError("empty");
	const reader = body.getReader();
	const cancel = () => { void reader.cancel().catch(() => {}); };
	signal.addEventListener("abort", cancel, { once: true });
	try {
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let text = "";
		let size = 0;
		for (;;) {
			const part = await reader.read().catch(() => {
				checkSignal(signal);
				throw new SourceError("network");
			});
			checkSignal(signal);
			if (part.done) break;
			size += part.value.byteLength;
			if (size > MAX_BODY) throw new SourceError("invalid");
			text += decoder.decode(part.value, { stream: true });
		}
		if (!size) throw new SourceError("empty");
		return JSON.parse(text + decoder.decode());
	} catch (error) {
		if (error instanceof SourceError) throw error;
		throw new SourceError("invalid");
	} finally {
		signal.removeEventListener("abort", cancel);
		cancel();
		reader.releaseLock();
	}
}

async function getJson(url: string, headers: Record<string, string>, signal: AbortSignal, official = false) {
	checkAccess(signal);
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { Accept: "application/json", ...headers },
			credentials: "omit",
			redirect: "error",
			signal,
		});
	} catch {
		checkSignal(signal);
		throw new SourceError("network");
	}
	if (signal.aborted || response.redirected || !response.ok) {
		void response.body?.cancel().catch(() => {});
		checkSignal(signal);
		if (response.redirected) throw new SourceError("invalid");
		const { status } = response;
		const code = official && (status === 401 || status === 403) ? "login" : status === 429 ? "rate" :
			status >= 500 && status < 600 ? "service" : "http";
		const header = response.headers.get("retry-after")?.trim() ?? null;
		const at = retryTime(header);
		throw new SourceError(code, at, status, at > 0 && !!header && !/^\d+$/.test(header));
	}
	return readJson(response, signal);
}

function accountId(token: string): string | undefined {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
		const id = claims["https://api.openai.com/auth"]?.chatgpt_account_id;
		if (claims.iss === "https://auth.openai.com" && typeof id === "string" && id && !/[^\w-]/.test(id)) return id;
	} catch { /* Not a Codex access token. */ }
}

type Registry = Pick<ExtensionContext["modelRegistry"],
	"getProvider" | "getRegisteredProviderIds" | "getProviderAuthStatus" | "getProviderAuth">;

function checkOfficial(registry: Registry, signal: AbortSignal) {
	checkAccess(signal);
	let allowed: boolean;
	let source: string | undefined;
	try {
		const provider = registry.getRegisteredProviderIds().includes(CODEX) ? undefined : registry.getProvider(CODEX);
		allowed = provider?.baseUrl === CODEX_BASE && !!provider.auth?.oauth;
		if (allowed) source = registry.getProviderAuthStatus(CODEX)?.source;
	} catch {
		throw new SourceError("unsupported");
	}
	checkAccess(signal);
	if (!allowed) throw new SourceError("unsupported");
	// Pi can report no source here just after login. The resolved auth must still be OAuth.
	if (source !== undefined && source !== "stored") throw new SourceError("login");
}

// Pi 1.12 cannot cancel getProviderAuth(). Wait for an old resolution to finish but never
// reuse its credentials. Aborting a waiter removes it, even if the host never settles.
const resolving = new WeakMap<Registry, EventTarget>();
async function authorization(registry: Registry, signal: AbortSignal) {
	while (resolving.has(registry)) await once(resolving.get(registry)!, "idle", { signal });
	checkOfficial(registry, signal);
	const lock = new EventTarget();
	resolving.set(registry, lock);
	let resolved;
	try {
		resolved = await registry.getProviderAuth(CODEX);
	} catch {
		checkSignal(signal);
		throw new SourceError("login");
	} finally {
		resolving.delete(registry);
		lock.dispatchEvent(new Event("idle"));
	}
	checkOfficial(registry, signal);
	const token = resolved?.auth?.apiKey;
	if (resolved?.source !== "OAuth" || typeof token !== "string" || !token) throw new SourceError("login");
	if (resolved.auth.baseUrl !== undefined && resolved.auth.baseUrl !== CODEX_BASE) throw new SourceError("unsupported");
	const id = accountId(token);
	if (!id) throw new SourceError("login");
	return { token, id };
}

export async function loadQuota(registry: Registry, signal: AbortSignal, bind?: (scope: string) => void) {
	const { token, id } = await authorization(registry, signal);
	checkAccess(signal);
	// A transient equality key only, never part of a snapshot. Token rotation also invalidates.
	bind?.(createHash("sha256").update(token).digest("hex"));
	const payload = await getJson(`${CODEX_BASE}/wham/usage`, {
		Authorization: `Bearer ${token}`,
		"ChatGPT-Account-Id": id,
	}, signal, true);
	checkSignal(signal);
	const windows = parseQuota(payload, Date.now());
	if (!windows.length) throw new SourceError("empty");
	// Native login and other Pi windows need not emit the companion event.
	if ((await authorization(registry, signal)).token !== token) throw new SourceError("changed");
	checkAccess(signal);
	return windows;
}

export async function loadForecast(signal: AbortSignal) {
	const payload = await getJson(`${FORECAST_SITE}api/forecast`, {
		"User-Agent": "pi-gpt-quota/0.2.0 (+https://github.com/EarthanLuo/pi-gpt-quota)",
	}, signal);
	checkSignal(signal);
	const forecast = parseForecast(payload, Date.now());
	if (!forecast.when && !forecast.promise && forecast.commitmentScore === undefined && forecast.p24 === undefined && forecast.p48 === undefined) {
		throw new SourceError("empty");
	}
	return forecast;
}
