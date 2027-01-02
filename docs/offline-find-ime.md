# Keep IME composition separate from document Find navigation

A Korean, Chinese or Japanese composition may produce multiple intermediate
input events before the user commits text. Previously each provisional value
walked the document, reset the selected match and could scroll to unrelated
text. Enter used to commit an IME candidate was also prevented and instead
advanced the selected match.

The search field retains the prior results during composition and searches
once on commit, including when the engine emits a duplicate final input.
Ordinary typing and Enter / Shift+Enter, F3 and Ctrl/Meta+G are unchanged
outside composition. Key handling also respects already-handled events and
the legacy WebView IME key code 229. Closing/resetting Find clears the
composition state. No recurring timers or external integrations are added.

## Verification

- Parent: 3198803b4309ed93d9080c27c59b7a67ddfd1ad1.
- Node offline viewer tests: original 89 passed / 2 new failed; changed
  91/91, including current-match preservation, single commit search, keyboard
  suppression, subsequent ordinary edits and legacy key event handling.
- Actual headless Chromium 143 with 2,001 synthetic paragraphs: CDP
  Input.imeSetComposition sent five successive Korean preedit strings
  followed by Input.insertText. Original document-walker calls were 1
  before, 6 in preedit and 7 on commit; changed calls were 1, 1 and 2.
  Thus six additional full-document scans became one. During preedit
  the changed viewer retained its prior 2/2 occurrence; a composition-
  flagged Enter DOM event was not prevented and did not navigate.
  Committed results were exactly 1/2, ordinary Enter advanced to 2/2,
  and an ordinary edit produced 1/2 again.
- The browser test blocked all non-file requests; only the synthetic
  initial_file and read_file invocations occurred. Physical keyboard IME
  integration and native Tauri WebViews remain untested. A document-walker
  count is not a native CPU or wall-clock performance measurement.
