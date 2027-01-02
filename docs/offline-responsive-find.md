# Responsive document find results

A window resize or change to the viewer's dimensions can cause responsive
HTML/CSS to show or hide text. Previously the find result count and
highlight remained stale until a query or disclosure change.

The open search now observes its viewer dimensions where supported and
listens for window resize (also the fallback without ResizeObserver).
A 120 ms trailing debounce coalesces resize drags into one scan after
the layout settles. It measures viewport/viewer dimensions only after
debouncing, skips a resize that returned to the previously searched
dimensions, preserves the exact retained match using the existing range
identity fix, and does not scroll. A close, query rescan or document change
cancels pending work; the observer is disconnected when the search closes.
There is no idle polling. The feature concerns responsive dimension
changes, not arbitrary CSS mutations unrelated to a resize.

Node 24.24.0: baseline 83/84, candidate 84/84 twice. The synthetic
regression verifies coalesced window/observer events, exact current
range and ordinal, unchanged-layout no-op, and cancellation on close.

Actual offline Chromium 143 with production viewer and bundled
DOMPurify: viewport 650→900→650 pixels changes visible responsive matches
2→3→2. Before, count remained 2 throughout; after, ordinal updates 2/2→3/3
→2/2 and the same original text-node offset 6 remains selected. Only
synthetic initial/read stubs were used.

An additional actual Chromium fixture with 1,000 retained matches and
five bursts of 100 rapid width changes/events verified exactly one
rescan per burst and zero when closed, in both independent runs. The
first prototype measured client dimensions on each event, which forced
layout: dispatch loop 293.8–1,248.5 ms per 100 events. Final deferral of
layout reads reduced the same dispatch loops to 0.4–17.4 ms (nine of
ten at 1.5 ms or below), while still executing one post-debounce scan
per burst. These are synthetic event-loop measurements excluding the
debounce wait and final scan, not actual application idle CPU, native
WebView or universal performance claims. No real documents, native
file access, accounts or network requests.
