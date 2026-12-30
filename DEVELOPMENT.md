# Developing pi-gpt-quota 0.2.0

## Ownership and contract

| Boundary | Responsibility | Never owns |
| --- | --- | --- |
| `index.ts`, `src/access.ts` | Main-TUI admission, hooks, one `/quota`, one below-editor widget, optional bus subscription and idempotent teardown | Auth files, conversation state or persistent settings |
| `src/sources.ts` | Resolve Pi OAuth, issue fixed GETs, bound streamed UTF-8 JSON to 256 KiB, map failures to codes and numeric metadata | Display strings, timer policy or a credential cache |
| `src/data.ts` | Pure `unknown + now → QuotaWindow[]` or `Forecast`; times in epoch milliseconds | Network, locale or clock reads |
| `src/policy.ts` | Pure eligibility, success/failure, invalidation and wall-clock adjustment on normalized snapshots | Timers, live registry, UI or raw HTTP |
| `src/poll.ts` | One source slot: current job, abort, deadline, scope equality, snapshot and latest change flag | Another source, Pi widgets or an event log |
| `src/monitor.ts` | One session alarm, two independent feeds, account and settle triggers | HTTP details or terminal layout |
| `src/view.ts`, `src/menu.ts` | Format the same state, select complete segments, scroll live details, dispatch explicit actions | Background scheduling or implicit refresh |

`Snapshot<T>` distinguishes an in-flight attempt from its last usable sample. `checkedAt` is the local completion time, not the source's timestamp. A failure drops the sample. `changed` compares normalized values, including timestamps, only when a previous successful sample exists in the same scope; missing comparison is unknown. `nextAt()` applies server constraints to the planned automatic time. `manualAt()` is a lower bound, not an appointment. Status and percentage rendering also check expiry at display time. Never persist a snapshot, even as hidden tool details.

### Wire assumptions

- Only `rate_limit.primary_window` and `secondary_window` count. Keep the slot for ties and sort by actual `limit_window_seconds`. `used_percent` must be a number in [0,100]. Unix seconds in `reset_at` take precedence even when elapsed; reject a future time more than a window plus five minutes away. A valid relative fallback is measured from reception and labeled approximate. A missing reset does not imply a new allowance. No model-specific additional limits, plan-name defaults or inferred windows.
- `reset_outlook.display_signal` supersedes `official_signal`, including explicit null. Match `commitment_floor_percent` to the signal's own schema; do not attach it to a standalone legacy `teased_window`. A promise can lack both score and date. Do not revive a target with an expired or malformed time. Reject impossible calendar dates, timezone-less timestamps, unverified chronology against a known last opportunity/reset and implausible future issuance.
- `rounded_24h` and `rounded_48h` are independent of promise scoring. When a cached prediction window closes, only its timing and score disappear; still-fresh odds can remain. For mixed envelopes, use the oldest known update from the contributing sources, flag partially missing ages, and expire malformed or excessively future-dated updates. An unknown age is not evidence of freshness. The two-hour source ceiling is independent of the local cache deadline.

### Refresh and shutdown

Startup, manual refresh and automatic deadlines enter `poll.refresh`. A request in flight wins over further triggers. The alarm is a one-shot `setTimeout` for the earliest effective network deadline, local midnight, range start, window end or stale boundary. Visual-only transitions do not force a fetch. A changed widget asks Pi for a render only if the selected text changes. Date labels use local calendar days, not fixed 24-hour offsets. Significant clock shifts are reconciled on the next poll interaction against `performance.now()`; no OS clock watcher is installed. Long sleeps or timezone changes may therefore be reflected only on the next render or wake.

- Personal: five-minute cadence, 15-second floor, ten-minute local ceiling. `agent_settled` for the current Codex provider is an early hint at most once per minute, not a measure of tokens spent. An elapsed window waits for new evidence; retry after 1, 2, 4, then at most 5 minutes, without additional early settle requests.
- Community: 15-minute cadence, one-minute floor, 30-minute local ceiling. Neither model activity nor an account event refreshes it. The two existing automatic destinations were kept rather than introducing a persistent consent setting or a third service. The README discloses the requests before installation.
- Transient failures retry after 1, 2, 4, 8, then 15 minutes. Manual requests can preempt soft backoff but not the ordinary floor, a 429 cooldown or `Retry-After`. HTTP dates stay absolute; delta seconds stay relative. Extreme delays do not overflow into a tight loop. Authentication and unsupported provider errors pause automatic polling. After native login, manual refresh works; a newly configured stored login can also be observed on Codex settle. `--offline` / `PI_OFFLINE` prevents startup; changing the flag later retires work at the next observed activity, not by file polling.
- The optional `pi-gpt-accounts:changed` event carries `undefined`. Do not consume an account ID from it. Abort and detach the old job synchronously, clear personal values including open details, then wait 150 ms to coalesce a burst. Rapid successive account starts are spaced by 1, 2, 4, 8, then 15 seconds. Enforce known server cooldowns even on switch: without a documented scope, assuming they belong only to one user could bypass a service limit. No shared process-wide balance cache or global quota lock.
- Pi 1.12.0 `ModelRegistry.getProviderAuth()` may initiate native OAuth renewal; unlike fetch it has no caller signal or read-only identity probe. Serialize unresolved calls per registry, cancel waiters, never lend an old resolution to a new job, and check eligibility before dispatch. A transient token digest is used only for equality in the personal slot and is never printed, stored on disk or sent. Re-resolve after a successful response to reject silent mid-request sign-in changes. A token rotation can conservatively discard a good result. Without an event, a change between checks is **not** immediately observable. Pi still owns already-started authorization work.
- A ten-second watchdog includes auth, headers and body. Only the current job may publish. Session replacement stops both slots, their timers and streams, the dialog, bus listener and widget. A fresh session starts with empty caches and cooldowns. Tree navigation alone does not start work. No requests in child, RPC, print or JSON modes. No model-facing tools, settings writes, command aliases or persistent debugging records.

### Simulate, do not replay

Run `node --experimental-strip-types --input-type=module` from this checkout and evaluate the following with synthetic state. This does not instantiate the extension, load a registry or perform I/O. Historical reconstruction from a Pi transcript is unsupported.

```js
import { personal, success, decide, nextAt } from './src/policy.ts';
const now = Date.UTC(2030, 0, 1);
const initial = { attempt: { at: now, reason: 'startup' } };
const sample = [{ slot: 'primary', seconds: 18000, remaining: 8, resetAt: now + 20000 }];
const state = success(structuredClone(initial), personal, sample, now);
console.log(decide(state, personal, now + 1000, 'manual')); // cooldown
console.log(nextAt(state) - now); // 20000
```

## Reproduce the checks

Tested on Windows 10 x64 build 19045, Node 22.24.0, npm 10.9.9, Pi 1.12.0. No runtime npm install is needed. `npm test` uses Node type stripping, synthetic fixtures, blocked transport defaults, a clock and an entry-point host double. It does not start Pi or read a real authorization store. The plain-text width stub is not proof of terminal layout.

```sh
npm test
TZ=UTC npm test
TZ=America/New_York npm test
```

For the optional Windows verification tools, use Git Bash. Set `PI_MODULES` to the absolute `node_modules` directory containing the trusted Pi 1.12.0 installation. The CLI and SDK must be from that installation. Install test helpers in their own directory **only**; use `--offline` with a populated npm cache. Never point a test at a personal profile.

```sh
(cd test/tools && npm ci --ignore-scripts --offline --no-audit --no-fund)
PI_DIST="$PI_MODULES/@earendil-works/pi-coding-agent/dist"
node test/tools/node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions \
  --module esnext --moduleResolution bundler --target es2023 --strict --skipLibCheck \
  --typeRoots ./test/tools/node_modules/@types --baseUrl "$PI_MODULES" index.ts
node --experimental-strip-types test/tools/pi-tui.mjs "$PI_DIST/cli.js"
```

The ConPTY runner starts the real Pi CLI with `--offline`, a new local home/agent/session/project under ignored `outputs/`, no auto-loaded extensions, tools, project context or prompts, and an allowlisted environment. The preload blocks unexpected Node network and process operations before importing Pi. Only after startup does a fixture expose the two fixed **mock** responses and a simulated clock. It drives keys, validates the active xterm cells and rejects unexpected calls. It is an integration harness for trusted code, not an OS sandbox. `--capture` writes cropped terminal cells to `asserts/` using Windows system fonts, never a shell screenshot or transcript. Test outputs are not automatically removed.

For the comparison, materialize the six original files from local Git history in a fresh `outputs/baseline` **only if absent**. No checkout, remote access or branch changes:

```sh
mkdir -p outputs
mkdir outputs/baseline && git archive 1992bb8 index.ts package.json src | tar -x -C outputs/baseline
node --experimental-strip-types test/compare.mjs
node --experimental-strip-types test/tools/pi-tui.mjs "$PI_DIST/cli.js" --capture
```

## Evidence and decisions

The following are real Pi 1.12.0 dark-theme ConPTY cells with **synthetic** values at 112 columns. They use the same account fixture, payload and local date. The old `84%` looked like a probability. The new label is a score out of 100; odds have their own row in [community details](asserts/forecast.png).

**Earlier 0.1.0 layout, `1992bb8` (English labels normalized for comparison)**

![Earlier widget layout showing an unlabeled 84 percent next to the community deadline](asserts/before.png)

**0.2.0**

![New widget labeling the community score as 84 out of 100](asserts/widget.png)

[Root menu](asserts/menu.png) · [32 columns](asserts/narrow.png) · [80 columns, HTTP 429](asserts/limited.png)

### Counters, not CPU estimates

Five alternating before/after runs per scenario. Median equals min and max for every count. The real extension entry points run against the same fake host, deterministic clock, instant successful mock GETs and unchanged data. Both branches must render both expected values and forecast and end with zero extension timers. The hour is half-open `[0, 3600 s)` including startup, without an early reset. Busy adds 179 Codex settle events at 20-second intervals. Browse opens `/quota` at 70 seconds, beyond both minimum gaps, visits personal details where available and exits. Counts include startup except the last column.

| Scenario, before → after | Personal GETs | Community GETs | Pi auth resolutions | Timer callbacks | Render requests after initial results |
| --- | ---: | ---: | ---: | ---: | ---: |
| Idle hour | 20 → 12 | 12 → 4 | 20 → 24 | 239 → 11 | 269 → 0 |
| Busy hour | 180 → 60 | 12 → 4 | 180 → 120 | 239 → 3 | 429 → 0 |
| Browse once | 2 → 1 | 2 → 1 | 2 → 2 | 4 → 0 | 6 → 2 |

Startup itself requested 3 → 2 renders. The one-shot alarm replaces the 15-second tick. Stable five- and fifteen-minute deadlines coincide; early settle refreshes replace upcoming personal deadlines. Unchanged text no longer requests a new frame. Lower request volume trades some freshness for quieter idle operation. The additional auth check **increases** idle registry resolutions by four; these are not counted as HTTP calls. No actual CPU, memory, network latency, live OAuth traffic or external usage was measured.

### Verification record

- Baseline: all 15 original tests passed. The updated suite retains applicable cases, changes assertions for the new English wording and slot lifecycle, and adds transport, parsing, pure scheduling, account race, entry-point, clock and shutdown regressions. Production TypeScript passed strict checking against the installed declarations.
- Real Pi CLI: menu arguments do not bypass the root; cached browsing leaves request counts unchanged. Verified 112/32/80 columns, independent 429 handling, online simulated reload, offline `/new`, one command and clean quit. The fixture observed three personal and two community GETs for the full new scenario, two total for the old screenshot.
- Optional interop: the separately maintained `pi-gpt-accounts` 0.2.0 local working tree's SDK smoke test was run read-only with this checkout in a fresh, private NTFS fixture. Seven simulated model calls, five empty invalidations, one synthetic native renewal, A→B→A and external switches, a held old quota response, reload and shutdown passed. This is not a check of a published companion release.
- Independent reviewers challenged account isolation, source age, storm behavior, narrow screens, render failures and clock shifts. Retained fixes have synthetic regression cases. Rejected argument shortcuts, cross-session caches, a second audit log, automatic account selection and per-account bypass of unknown server limits.
- Not verified: live response contracts, real account or OAuth behavior, other Pi versions/platforms, all terminal/font combinations, distribution or clean-machine installation. The tests do not certify unrelated extensions or isolate other OS users.
