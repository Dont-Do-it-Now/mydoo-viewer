# Keyboard find continuity

Previously pressing Ctrl+F again while the search bar was open rebuilt
all search ranges and returned to the first result, jumping the reading
position. Opening a retained query after closing the bar also lost its
selected ordinal, and users had to return to the input or click a button
to navigate.

- Ctrl/Meta+F focuses the already-open bar without another document walk.
- Ctrl/Meta+G or F3 selects the next match; Shift reverses. Reopening a
  retained query preserves the same-case/whole-word ordinal, and repeating
  advances once (with wrap). A same-file refresh clamps the old ordinal
  to the new result count before stepping. New document selection clears
  the remembered query state. Closing stores no DOM ranges.
- Details visibility toggles refresh the visible results without jumping.
  Ordinary query editing and its underlying search function remain
  byte-for-byte identical to the baseline.

Product behavior reference: [PDF.js keyboard dispatch](https://github.com/mozilla/pdf.js/blob/b9c0951e2d3077092c032c47caa17a8227714a4c/web/app.js) uses Ctrl/Meta+G to repeat the find, with Shift for previous;
[find bar](https://github.com/mozilla/pdf.js/blob/b9c0951e2d3077092c032c47caa17a8227714a4c/web/pdf_find_bar.js) focuses/selects without reopening an already-open bar.
The pinned [Apache-2.0 license](https://github.com/mozilla/pdf.js/blob/b9c0951e2d3077092c032c47caa17a8227714a4c/LICENSE)
was checked; this implementation is independently adapted to the viewer's
existing local DOM-range search and also supports F3.

## Verification

Node 24.24.0, exact frontend logic in synthetic VM DOM/IPC harness:
original 68/75 → candidate 75/75, syntax check clean. Tests include
100 repeated focus actions preserving the same active range, scroll and
ordinal, keyboard direction/wrap, unrelated modifiers, stale ordinal
clamping after refresh, and details visibility changes.

Final exact A/B benchmark pinned CPU 7, 5,000 synthetic text nodes (500
matches), 31 alternating batches of 20 actions after warm-up. Microseconds
per action, P50/P95/P99:

| Scenario | Before | After | Whole-document walks |
| --- | ---: | ---: | ---: |
| Repeated Ctrl+F focus | 8523.914 / 20956.451 / 30154.203 | 1.646 / 13.632 / 80.769 | 620 → 0 |
| Ordinary query change control | 7129.016 / 15528.559 / 20243.132 | 7054.474 / 27044.890 / 27306.019 | 620 → 620 |

Pre-final repeats also showed zero focus walks; query-edit timings varied
on the shared host. The final ordinary search function is byte-identical
to the original and has matching result/status parity and walk counts.
Control tails are noisy; no native query-edit speedup is claimed. This
represents eliminated redundant synthetic search work, not actual WebView
render latency, CPU or memory measurements. No real files, accounts,
native Tauri build or deployment were involved.
