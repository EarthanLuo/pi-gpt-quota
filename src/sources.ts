import { online } from "./access.ts";
import { parseForecast } from "./data.ts";

const MAX_BODY = 256 * 1024;
export const FORECAST_SITE = "https://codex-reset.com/";

export type Failure = "offline" | "timeout" | "network" | "invalid" | "rate" | "service" | "http" | "empty";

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

export async function loadForecast(signal: AbortSignal) {
	checkAccess(signal);
	let response: Response;
	try {
		response = await fetch(`${FORECAST_SITE}api/forecast`, {
			method: "GET",
			headers: {
				Accept: "application/json",
				"User-Agent": "pi-gpt-quota/0.3.0 (+https://github.com/EarthanLuo/pi-gpt-quota)",
			},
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
		const code = status === 429 ? "rate" :
			status >= 500 && status < 600 ? "service" : "http";
		const header = response.headers.get("retry-after")?.trim() ?? null;
		const at = retryTime(header);
		throw new SourceError(code, at, status, at > 0 && !!header && !/^\d+$/.test(header));
	}
	const payload = await readJson(response, signal);
	checkAccess(signal);
	const forecast = parseForecast(payload, Date.now());
	if (!forecast.when && !forecast.promise && forecast.commitmentScore === undefined && forecast.p24 === undefined && forecast.p48 === undefined) {
		throw new SourceError("empty");
	}
	return forecast;
}
