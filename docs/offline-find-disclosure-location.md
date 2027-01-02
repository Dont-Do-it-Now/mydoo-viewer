# Preserve search location when disclosures change

Opening or closing an HTML details section can insert or remove results
before the current search match. Previously the viewer kept the same
numeric index; it could therefore silently highlight a different
occurrence even though the original one was still visible.

Disclosure-triggered scans now snapshot the current range's exact start
and end nodes/offsets and compare them while rebuilding matches. If the
same range is still retained, its new ordinal is selected. Otherwise the
existing clamped ordinal fallback applies (including a hidden match or
one shifted beyond the 1,000-result retention limit). Ordinary query
changes and document replacements have no preferred range. No old range
is retained between scans, the DOM is not rewritten, and the toggle
still does not scroll the document.

Node 24.24.0: baseline 82/83, final 83/83 twice. Synthetic controls
verify opening and closing earlier results preserves the same text
node/offset, hiding that match falls back to the remaining result, and
no scrolling occurs. Actual offline Chromium 143 with the bundled
DOMPurify and production viewer confirmed the current result moved
incorrectly from chosen-node offset 6 to offset 0 when an earlier
disclosure opened; the fix retains offset 6 while the visible count and
ordinal change from 2/3 to 3/4 and back to 2/3. Only synthetic initial
and read-file stubs were invoked.

Two same-document paired timing runs, 40 alternating samples per
implementation after four warmups, milliseconds P50/P95/P99; the exact
same result is selected in the benchmark because no content changes
during the timing control:

| Retained matches | Old run 1 | New run 1 | Old run 2 | New run 2 |
|---|---:|---:|---:|---:|
| 40 | 0.3/0.8/1.9 | 0.3/0.7/1.0 | 0.2/0.5/1.8 | 0.2/0.4/0.5 |
| 1,000 | 16.2/27.7/194.9 | 15.6/27.8/42.4 | 14.5/27.3/77.3 | 16.7/27.3/140.8 |

An initial post-scan range search incurred extra DOM getter calls; the
final implementation compares the existing text offsets during range
construction instead. Ordinary no-preferred-range control at 1,000
matches was 14.8/22.1/23.9 → 14.4/22.7/23.8 ms. Timing tails are noisy;
this is a reading-location correctness fix, not a speedup claim.
No real documents, native access, accounts, or network were used.
