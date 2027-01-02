# Keep an open document outline's reading marker current

The outline identified the closest visible heading when it was opened, but
the marked entry stayed there as the reader scrolled the document below
the outline, used Find to jump to a later occurrence, or collapsed a
disclosure. The aria-current location and visual marker therefore became
stale until the outline was closed and reopened.

The open outline now updates its marker after a settled scroll, responsive
layout or disclosure change. An 80 ms coalescing timer makes at most one
geometry scan per settled burst; no periodic polling is added. A map of
the visible outline buttons is held only while the outline is open.
Only the old/new aria-current attributes are updated, without rebuilding
entries, changing keyboard focus or moving either scroll container. Both
panels share the existing ResizeObserver while at least one is open.
Closing the outline or replacing the document cancels pending work.
The previous outline keyboard navigation and IME-aware Find behavior remain.

## Verification

- Exact parent 8d6011aba8a8b269253b2ccc50255278ebf0dc27.
- Node offline regression tests: original 91 passed / 2 new failed before
  the fix; final 94/94 including scroll burst, collapsed disclosure,
  cancellation on replacement, focus preservation, and shared observer
  lifetime while either reader panel remains open.
- Actual headless Chromium 143, synthetic 120-section document:
  initial marker/focus Section 000. Scroll to Section 040 (document
  scrollTop 3043) with a 30-event burst. Original marker remained Section
  000; candidate marker became Section 040 after settle, focus stayed
  Section 000, document scroll 3043 and outline scroll 0 remained unchanged.
  The candidate made one 120-heading geometry scan after the burst, and
  no geometry scan on 25 events after closing. The initial observer may
  scan once more after the outline changes viewport layout.
- Blocked all non-file browser requests; only synthetic initial_file and
  read_file invoked. No native WebView or personal document tested.
  Count of geometry reads is not a claim about native CPU or frame time.
