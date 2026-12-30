# pi-gpt-quota

**See the unofficial Codex Reset community forecast below Pi’s editor, and use `/quota` to check what it means without sending another request.**

Planning a long task? `Community forecast by tomorrow 06:30` is a deadline from the community site, not a reset time for your plan. Open `/quota` → **Community forecast** to see the local date, source age and any model probabilities.

![Pi’s forecast widget: by tomorrow 06:30, signal 84/100, attributed to codex-reset.com](asserts/widget.png)

Captured from the real Pi 1.12.0 dark-theme TUI on Windows 10 x64 with Node 22.24.0. The forecast reply and clock were simulated. The UI is in English.

**Before going online:** the extension automatically sends an anonymous read-only GET to `https://codex-reset.com/api/forecast` at the start of an interactive main session, even when signed out. The site sees your IP address, request time and a fixed client identifier. Requests contain no cookies, credentials, account information, project or conversation content and do not follow redirects. Use `pi --offline` or don’t load the extension to avoid these requests.

## Try it in Pi

This checkout is local **0.3.0**. Use Node 22.19.0 or later and an interactive Pi terminal; Pi 1.12.0 on Windows 10 x64 is tested. There’s no separate runtime install, login, settings change or companion extension needed to use the forecast.

From this repository root:

```sh
pi -e ./index.ts    # One session, using this local checkout
pi install .        # Or persistently load this local package
```

If this directory is already loaded as a Pi package, don’t install it again. Use `/reload` to pick up local updates. An existing 0.2.0 installation keeps the same package name, `/quota` and widget location, but this release no longer reads or displays your personal allowance. For **personal quota**, use [pi-gpt-accounts](https://github.com/EarthanLuo/pi-gpt-accounts) 0.3.0 → `/gpt` → **Personal quota**. Upgrade both packages together if installed; they display separate lines and can run independently. There’s no stored data to migrate. This local release does not imply that the [GitHub version](https://github.com/EarthanLuo/pi-gpt-quota) has been updated.

1. Enter `/quota`, then choose **Community forecast**. Look for `Forecast deadline` and `Source updated`. `Last read` is when Pi got the reply, not when the site computed it.
2. If you want a fresh reply, choose **Refresh** → **Refresh forecast**. Opening either screen, scrolling or pressing Esc does not make a request. Background refreshes can still happen on their own schedule. Esc goes back one screen, then exits at the root; it does not stop an already-started refresh.

![The /quota root has two rows: Community forecast and Refresh](asserts/menu.png)

`/quota` always opens the root, even with arguments. Use ↑↓ to select or scroll and Enter to confirm. In a narrow terminal the widget drops whole segments, such as the score or attribution, rather than clipping a number or time. Full details and attribution are available in the menu. Enlarge the terminal if only the back hint fits.

## Read the forecast

- `by` means a deadline. A time without `by` may be a target or part of a range. Details distinguish them and show the date, seconds and UTC offset.
- `signal 84/100` measures the strength of a community signal. It is **not an 84% probability**. `24h 22% / 48h 39%` are the site’s model probabilities for a global or added-storage reset, not a guarantee of recovery for your plan. An undated promise can appear without a score or time. Missing values are never filled in.
- Once a cached forecast window ends, its time and score are hidden. Still-fresh model odds can remain. `Age unknown` means the source did not provide all update times; it does not mean the data is fresh.

![Community details show the forecast deadline, signal strength, model probability, source update and local request times](asserts/forecast.png)

## When does it refresh?

- Normally every **15 minutes**, or earlier at the end of a forecast window or when a known source timestamp reaches **2 hours**. Concurrent refreshes join the same request; the minimum gap is **60 seconds**, including manual refresh. Switching accounts or models and activity in a conversation have no effect.
- The widget may retain still-usable values while refreshing. A failed request clears those values instead of inventing a forecast. A local sample expires after at most **30 minutes**, independently of the two-hour source limit; invalid source timestamps can expire it immediately. Nothing is saved to disk or the conversation. Reloading, changing sessions or quitting clears it.
- Requests time out after **10 seconds**. Transient failures retry with backoff. `Rate limited` means manual refresh must wait too; the extension honors HTTP `Retry-After`. Open cached details to see the HTTP status or earliest retry. Offline sessions don’t mount the widget, but `/quota` explains why refresh is unavailable. RPC, JSON, print and subagent sessions do not start the monitor.

[32-column example](asserts/narrow.png) · [HTTP 429 example](asserts/limited.png) · [Design](PHILOSOPHY.md) · [Development and verification](DEVELOPMENT.md) · [Changelog](CHANGELOG.md) · [Issues](https://github.com/EarthanLuo/pi-gpt-quota/issues) · [MIT](LICENSE)

Forecast data: [codex-reset.com](https://codex-reset.com/) · [Forecast method](https://codex-reset.com/forecast-method) · [Usage and attribution requirements](https://codex-reset.com/developers). This project is not affiliated with OpenAI or Codex Reset. Please report issues with synthetic examples only, not real replies, credentials or unmasked screenshots.
