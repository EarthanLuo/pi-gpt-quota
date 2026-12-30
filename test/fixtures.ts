export const provider = "openai-codex";
export const baseUrl = "https://chatgpt.com/backend-api";
export const usage = `${baseUrl}/wham/usage`;
export const outlook = "https://codex-reset.com/api/forecast";
export const now = new Date(2030, 11, 30, 12).getTime();

export function credential(id = "synthetic") {
	const payload = Buffer.from(JSON.stringify({
		iss: "https://auth.openai.com", "https://api.openai.com/auth": { chatgpt_account_id: id, chatgpt_user_id: "sample" },
	})).toString("base64url");
	return { type: "oauth", access: `fixture.${payload}.dummy`, refresh: "synthetic", expires: now + 86400_000, accountId: id };
}

export const registry = {
	getProvider: () => ({ baseUrl, auth: { oauth: {} } }),
	getRegisteredProviderIds: () => [],
	getProviderAuthStatus: () => ({ configured: true, source: "stored" }),
	getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: credential().access } }),
};

export function sample(url: string, used = 32) {
	if (url === usage) return Response.json({ rate_limit: {
		primary_window: { limit_window_seconds: 18000, used_percent: 92, reset_at: new Date(2030, 11, 30, 14, 20).getTime() / 1000 },
		secondary_window: { limit_window_seconds: 604800, used_percent: used, reset_at: new Date(2031, 0, 4, 9, 15).getTime() / 1000 },
	} });
	if (url === outlook) return Response.json({ reset_outlook: {
		updated_at: new Date(now - 60_000).toISOString(),
		display_signal: { signal_type: "promise", window: { target_kind: "deadline", target_at: new Date(2030, 11, 31, 6, 30).toISOString() } },
		probabilities: { rounded_24h: 22, rounded_48h: 39, commitment_floor_percent: 84 },
	} });
	throw new Error("Unexpected URL");
}
