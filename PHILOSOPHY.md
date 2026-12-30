# Design principles

pi-gpt-quota answers one question: **What is the Codex Reset community predicting?** It does not report what is left of a plan or authorize any action. Prefer privacy and an honest unknown over an apparently complete answer.

1. **Forecast only.** One anonymous public feed, one widget, one slash command. No model registry, credentials, account IDs, conversation hooks, account plugins, tools or settings. An account or model change has no effect on the widget, cache, request or cooldown.
2. **One session owns the work.** The interactive main session owns one in-memory snapshot, one in-flight request, one wakeup alarm and its UI. An old session can’t publish a result to a new one. Nothing is restored from a transcript.
3. **One refresh policy.** Startup, explicit refresh, ordinary deadlines, forecast boundaries and retries use the same eligibility rules. A caller cannot bypass in-flight deduplication, the minimum gap or a server cooldown.
4. **Minimize transport.** Only the fixed public destination and headers, no cookies or redirects. Check mode and offline state where work is allowed; bound request time and decoded response size. Return normalized failures and numeric HTTP metadata, not raw server diagnostics.
5. **Browse before requesting.** `/quota` always starts with the same two choices. Reading the snapshot, previewing the refresh confirmation, scrolling and leaving do not initiate work.
6. **Inspect without replay.** Show the last trigger, observed result, source and local timestamps, change indicator and next eligible work. Simulate on supplied copies with explicit time. No historical reconstruction, second log or live replay.
7. **Preserve meaning at any width.** Deadlines, ranges, targets, promise signals, commitment scores and model odds are distinct. Keep zero when supplied; never invent a missing value or treat an elapsed prediction as recovery. Attribute the source in details and in the widget when it fits; drop whole segments before clipping values.
8. **Bound and retire background work.** No heartbeat. Wake for meaningful transitions only. Abort on timeout and teardown; discard late results even if a transport ignores abort.
9. **Prove what does not happen.** Assert that cached navigation and account-like activity send no requests, touch no authorization, and change no deadlines. Use synthetic payloads and isolated real Pi terminal cells, not real accounts or services.
