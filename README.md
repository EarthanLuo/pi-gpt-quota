# pi-gpt-quota

**See what is left of your ChatGPT plan below Pi's editor and when it resets. Use `/quota` to inspect details without sending another request.**

For example, suppose a long task is coming up and only 8% of the 5-hour allowance remains, with 68% of the weekly allowance left. Check `↻ 14:20` first: it is the regular reset time of the personal short window. The `Forecast by tmrw 06:30` on the right is a community forecast; do not plan personal capacity from it.

![Pi widget below the editor: 5h 8%, week 68%, with Forecast and signal 84/100 labeled separately](asserts/widget.png)

The screenshot is from a real interactive terminal on Windows 10 x64, Node 22.24.0, Pi 1.12.0, with the dark theme. The account, network responses and clock are synthetic data. The interface is in English; it does not replace Pi's footer or write quota data into the conversation.

**Before going online:** an interactive main session queries both sources automatically at startup. Personal quota sends the Codex OAuth authorization and account ID only to the official ChatGPT address. The community site [codex-reset.com](https://codex-reset.com/) receives separate anonymous requests, even when you are signed out. The site can still see your IP address, request time and fixed client identifier. It does not receive account details, credentials, quota, project or conversation content. Pi may refresh OAuth authorization while resolving it. To avoid these requests, start with `pi --offline` or do not load this extension.

## First run

Use Pi in an interactive terminal; the tested version above is recommended. No extra runtime dependencies are required, and the account-management extension is optional.

From this repository root, load the working copy in one of these ways:

```sh
pi -e ./index.ts    # One session
pi install .        # Persistent local installation (choose one)
```

If this directory is already loaded through `packages`, do not install it again. Run `/reload` in an open Pi session to load local updates. Remote versions include these changes only after the maintainer pushes them; the two commands below are alternatives that fetch the GitHub version rather than the unpublished local changes:

```sh
pi -e git:github.com/EarthanLuo/pi-gpt-quota
pi install git:github.com/EarthanLuo/pi-gpt-quota
```

1. If you see `Login required`, use Pi's `/login openai-codex`. If you manage accounts with `pi-gpt-accounts`, prefer `/gpt` so a direct login does not replace the active authorization. You can manually refresh personal quota after signing in.
2. Enter `/quota` and select `Personal quota`. You should see the remaining percentage and reset time for each window, the latest request reason and the next automatic query time. Press Esc to go back one level, then Esc again to exit.
3. When you need fresh data, choose `Refresh` → `Personal only`, `Community only` or `Both sources`. The two sources return independently. Esc only leaves the screen; it does not cancel a refresh that has already started.

![Quota menu: Personal quota is selected by default, followed by Community forecast and Refresh](asserts/menu.png)

`/quota` is the only command, and it always starts at the root menu even when arguments are supplied. Use ↑↓ to move or scroll through details and Enter to confirm. Opening, browsing and closing the menu do not send requests; already scheduled background updates still run.

## Which numbers can you use?

- **Personal quota** comes from the ChatGPT plan of Pi's built-in `openai-codex` provider, not API credits, model context room or the exclusive allowance of one model. Changing the chat model does not change the queried plan. Only valid windows returned by the service are shown; weekly plans do not get an invented 5h window. Compact rows show local time to the minute; details include the date, seconds and UTC offset. A `~` before a time means it was estimated from relative seconds.
- **Community forecast** is not an OpenAI announcement. `by` marks a forecast deadline, and ranges and exact target times are shown separately. `signal 84/100` describes only the signal strength recognized by the site; it is **not an 84% probability of reset**. `24h 22% / 48h 39%` are the site's model probabilities for a global or added-storage reset; they do not guarantee recovery of personal quota. Missing dates, scores or probabilities are not filled in.

![Community forecast details: Forecast deadline, Commitment score, 24h and 48h Model probability, source update time and local query time](asserts/forecast.png)

Narrow terminals prioritize personal quota, then reset times. Use `/quota` for anything that does not fit; enlarge the window if it is too narrow to operate safely.

![A 32-column terminal still shows both the short-window and weekly remaining percentages](asserts/narrow.png)

## When does it refresh?

| Source | Normal automatic interval | Additional triggers | Normal minimum gap |
| --- | --- | --- | --- |
| Personal quota | 5 minutes | Window expiry; Codex conversation end at least 60 seconds after the last request; account invalidation notice | 15 seconds |
| Community forecast | 15 minutes | Forecast window end, or a known source age of 2 hours | 60 seconds |

Concurrent requests from the same source are merged; manual refresh also respects cooldown and server `Retry-After`. When an account change is observed, old values are cleared and old queries cancelled, consecutive notifications are briefly coalesced before querying the new account, and server backoff is preserved. Without the account plugin, the authorization file is not watched, so an external switch may only be noticed at the next query. To check immediately, choose `Refresh` → `Personal only`.

- **Loading… / Refreshing…**: waiting for a result; cache that has not expired may remain visible. **Pending**: the original window ended; this does not mean quota has recovered.
- **Expired / Age unknown**: expired numbers are hidden; a missing source timestamp is not replaced with the local read time. Cache lives only in the current session; local freshness limits are 10 minutes for personal quota and 30 minutes for community forecasts.
- **Rate limited / Connection failed / Timed out / Service unavailable**: inspect the HTTP status or retry time in details. A failure clears that source's old values and never substitutes 0% or 100%. Transient failures back off automatically; login-required and unsupported endpoints pause automatic queries.

![When the personal endpoint is rate limited, Quota shows Rate limited and Forecast remains independently visible](asserts/limited.png)

<details>
<summary>Data addresses, runtime scope and troubleshooting</summary>

Read-only GET requests: `https://chatgpt.com/backend-api/wham/usage` and the [Codex Reset public forecast API](https://codex-reset.com/api/forecast). Neither follows redirects or sends cookies. The official address is not a stability guarantee; API changes may produce `No data` or `Invalid response`. An `openai` sign-in is not `openai-codex`; custom providers, proxy base URLs and API keys are not used for personal queries.

The extension does not store credentials, responses, quota history or logs, does not switch accounts and does not claim or redeem resets. RPC, JSON, print, subagent and offline sessions do not start monitoring. Reloading, switching sessions and exiting clear monitoring state. When reporting issues, provide only synthetic reproductions and never attach real credentials, responses or unmasked screenshots.

</details>

[Design principles](PHILOSOPHY.md) · [Development and measured comparison](DEVELOPMENT.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/EarthanLuo/pi-gpt-quota/issues) · [MIT](LICENSE)

Forecast data source: [codex-reset.com](https://codex-reset.com/) · [Forecast method](https://codex-reset.com/forecast-method) · [Usage and attribution requirements](https://codex-reset.com/developers). This project is not affiliated with OpenAI or Codex Reset.
