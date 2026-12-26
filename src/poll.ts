import { SourceError } from "./sources.ts";

export interface Snapshot<T> {
	data?: T;
	checkedAt?: number;
	error?: string;
}

interface Options<T> {
	load: (signal: AbortSignal) => Promise<T>;
	interval: number;
	minGap: number;
	expires: (data: T) => (number | undefined)[];
}

// Each source has its own clock and in-flight request: a slow forecast never blocks the quota row.
export function poll<T>(options: Options<T>, signal: AbortSignal, changed: () => void) {
	let snapshot: Snapshot<T> = {};
	let pending: Promise<void> | undefined;
	let next = 0;
	let notBefore = 0;

	async function run() {
		try {
			const data = await options.load(signal);
			if (signal.aborted) return;
			const now = Date.now();
			snapshot = { data, checkedAt: now };
			next = now + options.interval;
			for (const expiry of options.expires(data)) {
				if (expiry && expiry > now) next = Math.min(next, expiry);
			}
		} catch (err) {
			if (signal.aborted) return;
			// Never show an old balance after logout, a reset, or a failed account switch.
			snapshot = { error: err instanceof SourceError ? err.message : "连接失败" };
			notBefore = Math.max(notBefore, err instanceof SourceError ? err.retryAt : 0);
			next = Date.now() + 60_000;
		}
		changed();
	}

	return {
		get snapshot() { return snapshot; },
		refresh(early = false) {
			if (pending) return pending;
			const now = Date.now();
			if (signal.aborted || now < notBefore || (!early && now < next)) return;
			notBefore = now + options.minGap;
			pending = run().finally(() => { pending = undefined; });
			return pending;
		},
	};
}
