# Changelog

## [0.2.0]

### Changed

- `/quota` now opens an English cache-first menu, even with arguments. Select **Refresh** to request one source or both; Esc navigates back. The old command no longer forces two requests or waits for a notification.
- Distinguish community windows, promise signals, commitment scores out of 100 and model probabilities. Show source age separately from local check time. Keep whole personal values first at narrow widths.
- Replace the 15-second heartbeat with a deadline alarm. Ordinary personal and community refresh intervals are now five and fifteen minutes instead of three and five. Early settle checks apply to Codex activity, no more than once a minute. Signed-out or unsupported sources pause rather than polling indefinitely.

### Fixed

- Retire old jobs and visible values on account invalidation. Recheck authorization before publishing, serialize unresolved host auth, and preserve known server cooldowns through account changes.
- Bound request time and body size, honor `Retry-After`, back off transient failures and distinguish unavailable, expired, pending, rate-limited and failed data without inventing balances.
- Dispose session-owned resources and suppress unchanged widget redraws. No persistent migration, new data destination, model tool or runtime dependency.

## [0.1.0]

- Initial ChatGPT plan widget, Codex Reset forecasts, `/quota` refresh notification and optional account-change listener.
