import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { parseForecast, parseQuota } from "./data.ts";

const CODEX_BASE = "https://chatgpt.com/backend-api";
export const FORECAST_SITE = "https://codex-reset.com/";
export const LOGIN = "/login openai-codex";

// Only fixed, local messages are safe for display. Do not echo fetch or OAuth errors.
export class SourceError extends Error {
	retryAt: number;
	constructor(message: string, retryAt = 0) {
		super(message);
		this.retryAt = retryAt;
	}
}

function retryTime(header: string | null): number {
	if (!header) return 0;
	const at = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
	return Number.isFinite(at) ? at : 0;
}

async function getJson(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
	const response = await fetch(url, {
		headers: { Accept: "application/json", ...headers },
		credentials: "omit",
		redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	});
	if (!response.ok) {
		void response.body?.cancel().catch(() => {});
		const retryAt = retryTime(response.headers.get("retry-after"));
		if (response.status === 401 && url.startsWith(CODEX_BASE)) throw new SourceError(LOGIN);
		throw new SourceError(`HTTP ${response.status}`, retryAt);
	}
	return response.json();
}

function accountId(token: string): string | undefined {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
		const id = claims["https://api.openai.com/auth"]?.chatgpt_account_id;
		if (claims.iss === "https://auth.openai.com" && typeof id === "string" && /^[\w-]+$/.test(id)) return id;
	} catch { /* Not a Codex access token. */ }
}

type Registry = Pick<ExtensionContext["modelRegistry"], "getProvider" | "getProviderAuth">;

export async function loadQuota(registry: Registry, signal: AbortSignal) {
	// The separate `openai` sign-in is scoped to api.openai.com, not this endpoint.
	const provider = "openai-codex";
	if (registry.getProvider(provider)?.baseUrl !== CODEX_BASE) throw new SourceError("需要官方 Codex 接口");
	const auth = await registry.getProviderAuth(provider);
	signal.throwIfAborted();
	const token = auth?.auth.apiKey;
	if (auth?.source !== "OAuth" || !token) throw new SourceError(LOGIN);
	if (auth.auth.baseUrl && auth.auth.baseUrl !== CODEX_BASE) throw new SourceError("非官方接口");
	const id = accountId(token);
	if (!id) throw new SourceError(LOGIN);
	const payload = await getJson(`${CODEX_BASE}/wham/usage`, {
		Authorization: `Bearer ${token}`,
		"ChatGPT-Account-Id": id,
	}, signal);
	const windows = parseQuota(payload);
	if (!windows.length) throw new SourceError("未返回套餐窗口");
	return windows;
}

export async function loadForecast(signal: AbortSignal) {
	const payload = await getJson(`${FORECAST_SITE}api/forecast`, {
		"User-Agent": "pi-gpt-quota/0.1.0 (+https://github.com/EarthanLuo/pi-gpt-quota)",
	}, signal);
	const forecast = parseForecast(payload);
	if (!forecast.when && forecast.commitmentScore === undefined && forecast.p24 === undefined && forecast.p48 === undefined) {
		throw new SourceError("暂无预测");
	}
	if (forecast.updatedAt && Date.now() - forecast.updatedAt > 2 * 60 * 60_000) throw new SourceError("预测已过期");
	return forecast;
}
