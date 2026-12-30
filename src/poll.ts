import { decide, failure, invalidate, manualAt, nextAt, rebase, success, type Policy, type Snapshot, type Trigger } from "./policy.ts";
import { SourceError } from "./sources.ts";

// One source owns one slot. Job identity, not AbortSignal cooperation, controls delivery.
type Load<T> = (signal: AbortSignal, bind: (scope: string) => void) => Promise<T>;
export function poll<T>(policy: Policy<T>, load: Load<T>, changed: () => void) {
	let snapshot: Snapshot<T> = { next: { at: 0, reason: "startup" } };
	let stopped = false;
	let scope: string | undefined;
	let active: { controller: AbortController; timeout: NodeJS.Timeout } | undefined;

	let offset = Date.now() - performance.now();
	function align(now: number) {
		const current = now - performance.now();
		if (Math.abs(current - offset) < 1000) return false;
		snapshot = rebase(snapshot, Math.round(current - offset));
		offset = current;
		if (snapshot.next) snapshot.next.at = Math.max(snapshot.next.at, manualAt({ ...snapshot, retryDate: undefined }, policy));
		return true;
	}

	function cancel() {
		const job = active;
		active = undefined;
		if (!job) return;
		clearTimeout(job.timeout);
		job.controller.abort();
	}

	function refresh(reason: Trigger) {
		if (stopped) return "skip";
		const at = Date.now();
		const clockChanged = align(at);
		const decision = decide(snapshot, policy, at, reason);
		if (decision !== "started") {
			if (clockChanged) changed();
			return decision;
		}
		const controller = new AbortController();
		function finish(result: { data: T } | { error: unknown }) {
			if (active?.controller !== controller) return;
			clearTimeout(active.timeout);
			active = undefined;
			const now = Date.now();
			align(now);
			if ("data" in result) snapshot = success(snapshot, policy, result.data, now);
			else {
				const { code, retryAt, status, absolute } = result.error instanceof SourceError ? result.error : new SourceError("network");
				snapshot = failure(snapshot, policy, { code, retryAt, status, absolute }, now);
			}
			changed();
		}
		const timeout = setTimeout(() => {
			const error = new SourceError("timeout");
			controller.abort(error);
			finish({ error });
		}, 10_000).unref();
		active = { controller, timeout };
		snapshot = { ...snapshot, loading: true, attempt: { reason, at }, next: undefined };
		changed();
		// Bound the entire operation, even if Pi's non-cancellable auth resolution is slow.
		function bind(key: string) {
			if (active?.controller !== controller || key === scope) return;
			scope = key;
			if (snapshot.data === undefined) return;
			snapshot = { attempt: snapshot.attempt, loading: true };
			changed();
		}
		try {
			void load(controller.signal, bind).then(data => finish({ data }), error => finish({ error }));
		} catch (error) { finish({ error }); }
		return decision;
	}

	return {
		get snapshot() { return snapshot; },
		refresh,
		due(now: number) {
			if (stopped) return;
			align(now);
			if (snapshot.next && now >= nextAt(snapshot)) refresh(snapshot.next.reason);
		},
		reset() {
			if (stopped) return;
			cancel();
			scope = undefined;
			const now = Date.now();
			align(now);
			const next = invalidate(snapshot, now);
			if (next === snapshot) return;
			snapshot = next;
			changed();
		},
		stop() { stopped = true; cancel(); scope = undefined; snapshot = {}; },
	};
}
