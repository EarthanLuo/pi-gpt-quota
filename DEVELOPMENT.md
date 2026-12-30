# Developing pi-gpt-quota 0.3.0

## Ownership and contract

| Boundary | Responsibility |
| --- | --- |
| `index.ts`, `src/access.ts` | Admit the interactive main session; register `/quota` and a `pi-gpt-quota` widget with `belowEditor`; mount, redraw and retire UI. |
| `src/sources.ts` | Make the fixed anonymous GET; reject redirects; bound streamed UTF-8 JSON to 256 KiB; return normalized data or fixed failure codes and numeric HTTP metadata. |
| `src/data.ts` | Pure `unknown + now → Forecast`; time fields use epoch milliseconds. |
| `src/policy.ts` | Pure eligibility, deadlines, backoff, freshness and wall-clock adjustment on one forecast snapshot. |
| `src/poll.ts`, `src/monitor.ts` | Own one job with abort and watchdog, one session alarm and permission to publish. |
| `src/view.ts`, `src/menu.ts` | Render the same snapshot, fall back by whole segments, scroll live cached details, and dispatch only a confirmed refresh. |

There is no registry/auth access, settings storage, tool, package-to-package import, account/model event subscription, or `agent_settled` handling. Account and model changes do not change snapshot, deadlines, cooldown, UI or in-flight work. `session_start` and `session_shutdown` are the only registered hooks; the host reloads the runtime for new/resumed/forked sessions. Tree navigation alone starts no work. Pi may initialize its own services, independently of this extension.

### Wire assumptions and accuracy

- `reset_outlook.display_signal` supersedes `official_signal`, including explicit null. Match `commitment_floor_percent` to the signal’s schema; do not attach it to a standalone legacy `teased_window`. A promise can lack both score and date. Reject impossible or zone-less timestamps, elapsed targets, implausibly future issuance, and chronology that cannot be verified against a known previous opportunity/reset.
- `rounded_24h` and `rounded_48h` are independent of commitment scoring and may be zero. As a cached prediction window closes, its timing and score disappear; fresh odds can remain. For mixed envelopes, use the oldest known contributing update, flag partially missing ages, and expire malformed or excessively future-dated updates. An unknown age is not evidence of freshness.
- `checkedAt` records local completion, not the source timestamp. `changed` compares normalized values (including timestamps) only when a previous usable reply is available in the same session; otherwise the comparison is unknown. A failure drops the sample and does not print the server body. The two-hour source ceiling is independent of the 30-minute local ceiling. Views check expiration before presenting numbers.

### Refresh and shutdown

Normal automatic cadence is 15 minutes. A future prediction end or known source-age ceiling can advance the deadline; a one-minute start-to-start floor always applies. One unref’d one-shot alarm picks the earliest effective network or visual deadline (local midnight, range start, window end, staleness). A visual wake does not itself force a request. Date labels use local calendar days. Render the widget again only when selected text changes.

All triggers use the same eligibility rules. While a request runs, another trigger joins it. Transient failures back off by 1, 2, 4, 8 and then 15 minutes. Manual refresh can preempt soft backoff but not the floor, HTTP 429 cooldown or `Retry-After`. Delta seconds follow monotonic time; HTTP dates stay absolute. An unrepresentable delay cannot cause a tight loop. Significant wall-clock shifts are reconciled at the next poll interaction against `performance.now()`; there’s no clock or timezone watcher.

The ten-second watchdog covers headers and body. Replacing or shutting down a session clears the alarm and UI, with abort and identity checks preventing publication by retired work. `--offline` or `PI_OFFLINE` prevents startup. If offline mode is observed later (a wake, completion, or explicit refresh), the monitor retires for the rest of the session without sending another request. Browsing alone does not trigger work or poll configuration.

### Simulate, don’t replay

Evaluate this with `node --experimental-strip-types --input-type=module` from the checkout. It does not start Pi or perform I/O. Transcript reconstruction is unsupported.

```js
import { success, decide, nextAt } from './src/policy.ts';
const now = Date.UTC(2030, 0, 1);
const initial = { attempt: { at: now, reason: 'startup' } };
const sample = { p24: 0, updatedAt: now, when: { kind: 'deadline', at: now + 120_000 } };
const state = success(structuredClone(initial), sample, now);
console.log(decide(state, now + 1000, 'manual')); // cooldown
console.log(nextAt(state) - now); // 120000
```

## Reproduce the checks

Tested on Windows 10 x64 build 19045, Node 22.24.0, npm 10.9.9, TypeScript 5.9.3, Pi 1.12.0. No runtime npm install is needed. Unit checks use synthetic fixtures, blocked transport/auth-file access and a host double that rejects registry/auth/model lookups, companion subscriptions and command discovery. Treat the plain-text width stub as a unit check, not proof of real terminal layout.

```sh
npm test
TZ=UTC npm test
TZ=America/New_York npm test
node --experimental-strip-types test/compare.mjs
```

Use Git Bash for the Windows ConPTY tool. Set `PI_MODULES` to the absolute `node_modules` directory of a trusted installed Pi 1.12.0. Reuse the preinstalled `test/tools/node_modules` when present. If you need to provision helpers locally, use a populated npm cache and a fresh `test/tools` dependency directory (`cd test/tools && npm ci --ignore-scripts --offline --no-audit --no-fund`). This is not a production dependency.

```sh
PI_DIST="$PI_MODULES/@earendil-works/pi-coding-agent/dist"
node test/tools/node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions \
  --module esnext --moduleResolution bundler --target es2023 --strict --skipLibCheck \
  --typeRoots ./test/tools/node_modules/@types --baseUrl "$PI_MODULES" index.ts
node --experimental-strip-types test/tools/pi-tui.mjs "$PI_DIST/cli.js"
# Add --capture to the preceding command to update the five current images in asserts/.
```

The runner launches the real Pi CLI with `--offline`, a fresh home/agent/session/project under ignored `outputs/`, no model credentials, no auto-loaded extensions or project resources, and an allowlisted environment. A preload guards Node network and process operations; the test extension exposes only the fixture forecast, simulated clock and a legacy account-event stimulus. It doesn’t load the account plugin or send model input. The runner drives keys and asserts active terminal cells and counts; it records only sanitized fixture markers, not terminal transcripts. This is for trusted code, not an OS sandbox. Capture crops and rasterizes only selected cells with Windows fonts; existing outputs are not cleaned up.

## Verification record

- `npm test`: 44 checks passed (including subtests). Covers fixed anonymous GET and blocked registry/auth access, account/model/settle independence during in-flight work and 429 cooldown, cache browsing without requests, transport limits, stale/expired forecasts, clock changes, narrow widths and teardown.
- Strict TypeScript check passed against the installed Pi 1.12.0 declarations. The counter tool compared six idle and five busy synthetic hours: **4 forecast requests, 3 timer wakes, 0 widget redraws after startup** in each hour. Busy adds 179 account-switch/model-select/settle rounds. These are deterministic counts, not CPU, memory or network measurements.
- Isolated Pi TUI: 112 columns with forecast and attribution; widget verified below editor; argument-invoked root and cached details; 32-column widget and navigation; explicit refresh returns mock HTTP 429, a second confirmation is blocked, and cached details show retry time at 80 columns; `/reload`, offline `/new` and clean quit. Exactly three forecast GETs (startup, explicit refresh, reload) reached the mock and no other destination. The five current [screenshots](asserts) are from this test.
- Not verified here: live API contracts or forecast accuracy, other Pi versions/platforms, clean-machine installation or distribution, or the separate account plugin’s SDK acceptance. The extension doesn’t rely on that plugin or any interop handshake.

[Historical screenshot](asserts/before.png): the 0.1.0 widget (`1992bb8`) combined two feeds and displayed a community signal as `84%`. That image is historical only; it does not depict the current widget or serve as a fixture for the counter tool.
