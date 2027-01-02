# Search text in transparent layout wrappers and hidden breaks

Visible text can belong to a CSS display:contents wrapper that has no layout rectangle of its own. Find now checks a reusable text Range for those wrappers, while still excluding hidden ancestors. A hidden or display:none BR no longer breaks a searchable span, while a layout-visible BR or a visibility:hidden BR (which still occupies a line break) remains a separator. Native checkVisibility is used for layout breaks and hidden containing boxes when available; older webviews retain a rectangle fallback. The normal search path prechecks excluded element types once per search instead of walking every text node when none are present.

## Verification

- `node --check src/main.js && node --test test/viewer-loading.test.cjs`: 79/81 before and 81/81 after.
- Actual local Chromium 143.0.7499.0 with production viewer script, bundled DOMPurify and an inert native-command stub: the previous code omitted four visible synthetic results (a three-node boxless wrapper, a hidden-attribute BR, a display:none BR, and a standalone boxless word). All four now match the correct text ranges. A visible BR and a visibility:hidden BR still prevent cross-line matches, and a boxless descendant of display:none remains excluded. Only synthetic initial-file/read-file commands were called, no actual document or network access.

## Synthetic no-match performance controls

Two same-page paired runs using the previous exact runFind/visibleTextNode functions and the current functions on the same 2,000-paragraph DOM. Thirty alternating samples after warmup, exact zero-match result at every sample; P50/P95/P99 milliseconds per search:

- Ordinary text: 26.8/55.4/165.4 to 24.1/31.7/435.7; repeat 28.2/75.8/97.0 to 26.5/256.1/362.7.
- Visible BR: 23.0/161.1/231.7 to 21.0/36.9/57.6; repeat 22.0/118.1/315.9 to 18.9/46.6/150.5.
- Hidden BR: 26.2/73.9/99.1 to 26.7/65.8/616.0; repeat 18.1/33.9/296.5 to 19.2/49.7/101.5.
- Visible boxless wrappers: 19.2/109.6/240.7 to 30.1/210.1/274.8; repeat 18.7/20.4/20.8 to 27.1/40.2/43.6.
- Hidden boxless wrappers: 20.1/37.4/45.3 to 23.4/49.3/55.6; repeat 19.6/22.8/23.3 to 20.8/26.5/32.7.

Boxless text requires layout work the previous implementation omitted; the visible-wrapper median overhead reflects restoring searchable content. Hidden-wrapper and hidden-break overhead is explicitly recorded. The initial per-break rectangle and repeated Range allocation prototype was narrowed to the native visibility check, a reusable Range, and prechecking excluded ancestors, improving ordinary and visible-break medians. Tail values fluctuate on the shared host. No universal performance gain or native desktop claim is asserted.
