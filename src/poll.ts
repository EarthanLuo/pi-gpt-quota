import { decide, failure, nextAt, rebase, success, type Snapshot, type Trigger } from "./policy.ts";
import { loadForecast, SourceError } from "./sources.ts";
import type { Forecast } from "./data.ts";

// Job identity, not AbortSignal cooperation, controls publication.
export function poll(changed: () => void) {
	let snapshot: Snapshot = { next: { at: 0, reason: "startup" } };
	let stopped = false;
	let active: { controller: AbortController; timeout: NodeJS.Timeout } | undefined;
	let offset = Date.now() - performance.now();

	function align(now: number) {
		const current = now - performance.now();
		if (Math.abs(current - offset) < 1000) return false;
		snapshot = rebase(snapshot, Math.round(current - offset));
		offset = current;
		return true;
	}

	function refresh(reason: Trigger) {
		if (stopped) return "skip";
		const at = Date.now();
		const clockChanged = align(at);
		const decision = decide(snapshot, at, reason);
		if (decision !== "started") {
			if (clockChanged) changed();
			return decision;
		}
		const controller = new AbortController();
		function finish(result: { data: Forecast } | { error: unknown }) {
			if (active?.controller !== controller) return;
			clearTimeout(active.timeout);
			active = undefined;
			const now = Date.now();
			align(now);
			if ("data" in result) snapshot = success(snapshot, result.data, now);
			else {
				const { code, retryAt, status, absolute } = result.error instanceof SourceError ? result.error : new SourceError("network");
				snapshot = failure(snapshot, { code, retryAt, status, absolute }, now);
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
		void loadForecast(controller.signal).then(data => finish({ data }), error => finish({ error }));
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
		stop() {
			stopped = true;
			const job = active;
			active = undefined;
			snapshot = {};
			if (!job) return;
			clearTimeout(job.timeout);
			job.controller.abort();
		},
	};
}
