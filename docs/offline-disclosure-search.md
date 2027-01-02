# Search visibility in collapsed disclosures

A native HTML details element can report layout rectangles for descendants that are not actually displayed while it is closed. Search and the outline's current-location marker now explicitly respect every containing closed disclosure. Only its first summary is visible, even for direct text nodes, nested disclosures and secondary summary elements. Explicit fragment or outline navigation still opens the relevant disclosure as before. The ordinary-document search path uses the former text visibility predicate directly; its single precheck avoids ancestor walks when there are no closed details.

## Verification

- `node --check src/main.js && node --test test/viewer-loading.test.cjs`: 77/79 before and 79/79 after, including hidden direct/indirect text, nested toggle refresh and outline current-location regression.
- Actual local Chromium 143.0.7499.0, production script and bundled DOMPurify, inert native-command stub: the synthetic document previously reported 10 matches regardless of two nested sections being closed. After the change the sequence is 4 (outer closed), 8 (outer open), 10 (inner open), 4 (outer reclosed), with the visible summaries and direct text verified. Only synthetic initial-file/read-file commands were seen.

## Synthetic no-match performance control

Two runs on the same Chromium page, alternating the prior exact runFind body and the current runFind after five warmups, 40 measurements each. The two paths share all unchanged helpers and exactly the same 3,000-paragraph / 6,000-text-node DOM; every search returned zero matches. Times are milliseconds per complete search, P50/P95/P99. The collapsed fixture puts those paragraphs behind one closed disclosure; ordinary fixture has no disclosures.

| Case | Run 1 old → new | Run 2 old → new |
|---|---|---|
| Ordinary | 46.5/118.6/167.7 → 47.2/78.2/121.7 | 40.4/55.9/86.7 → 40.8/52.0/280.3 |
| Collapsed | 79.8/156.8/238.8 → 9.2/22.8/30.2 | 71.2/232.7/582.7 → 9.4/45.2/67.6 |

Ordinary median is essentially flat (about 1% difference) and tails vary on the shared host; no ordinary-document speedup is asserted. Collapsed text avoids unnecessary layout/style work and no longer contributes invisible results. No real documents or network access were used, and native desktop/webview behavior is not asserted.
