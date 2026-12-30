export const outlook = "https://codex-reset.com/api/forecast";
export const now = new Date(2030, 11, 30, 12).getTime();

export function sample(url: string = outlook) {
	if (url === outlook) return Response.json({ reset_outlook: {
		updated_at: new Date(now - 60_000).toISOString(),
		display_signal: { signal_type: "promise", window: { target_kind: "deadline", target_at: new Date(2030, 11, 31, 6, 30).toISOString() } },
		probabilities: { rounded_24h: 22, rounded_48h: 39, commitment_floor_percent: 84 },
	} });
	throw new Error("Unexpected URL");
}
