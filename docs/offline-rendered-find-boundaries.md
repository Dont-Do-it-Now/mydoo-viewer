# Find rendered block boundaries

The viewer previously divided text into blocks by HTML tag name. This
missed real contiguous phrases when a DIV was styled inline or
display:contents, and reported false matches joining text across a SPAN
styled display:block. Find now uses computed display boundaries and a
scan-local cache of nearest layout blocks, reusing the text visibility
probe's computed display. Inline and boxless wrappers are transparent;
block, list, grid/flex and table layout boundaries keep separate searches.
No DOM text is rewritten, and range endpoints remain in the original text
nodes. Existing hidden text, disclosure, BR, and highlighting rules remain.

Node 24.24.0: existing 81 tests plus the new rendered-boundaries fixture;
baseline 81/82, candidate 82/82 twice. Actual offline Chromium 143 with
the production script and bundled DOMPurify on synthetic HTML:
- DIV contents and inline, and nested contents: three formerly missed
  phrase matches are now found with exact endpoints.
- SPAN block: two formerly false cross-block matches are no longer found.
- Ordinary inline phrase and both ordinary block negative cases remain
  unchanged. Native stubs only observed initial-file and synthetic read.

Same-page paired no-match scan, 2,000 synthetic paragraphs/containers,
30 samples per implementation after 4 warmups, milliseconds
P50/P95/P99 (old→new). Two independent runs include a first equivalent
implementation before the final direct-parent fast path; final run
shown below:

| Workload | Before | After |
|---|---:|---:|
| Plain paragraphs | 9.6/13.8/44.9 | 10.8/20.7/64.6 |
| Ordinary inline | 21.4/26.4/31.0 | 24.7/40.8/53.0 |
| Nested inline | 27.2/45.0/53.1 | 33.3/48.8/87.5 |
| Contents wrappers | 37.7/113.0/124.4 | 37.0/60.2/62.8 |
| CSS block wrappers | 28.7/33.3/81.9 | 30.8/84.2/152.8 |

Correct layout requires checking computed ancestor display, so ordinary
and nested scans have measurable overhead (roughly 3–6 ms median at
2,000 paragraphs in this run); tails are noisy. The cache exists only
for this search and does not retain document nodes across scans. No
universal speed or native WebView claim. No real document, native file
access, account or network request was used.
