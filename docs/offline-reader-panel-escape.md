# Escape dismisses one reader panel

Search and document outline may be open simultaneously. Previously two
independent document key handlers both consumed one Escape key, clearing
search highlights, closing the outline and moving focus twice. The
reader now handles Escape in one place: dismiss the focused panel or its
toggle, otherwise the most recently opened panel, and restore its own
toggle focus. The other panel's state remains intact. Composing IME and
already-handled key events are ignored, so Escape can cancel a composition
without unexpectedly dismissing the reader controls.

Native behavior was verified in actual headless Chromium 143 using a
synthetic HTML document and an inert read-file bridge. Both controls were
open with the second of two matches selected. One Escape while the
outline was focused used to close both and clear the match; after the
fix only the outline closed, search retained 2 / 2 and its current
range index, and focus returned to the outline button. Escape with
search focused then dismissed search only. A synthetic composing event
dismissed neither; a final Escape dismissed the remaining outline. No
external requests or actual documents; only initial_file and synthetic
read_file bridge calls.

Node tests 84/86 before the fix, 86/86 after; syntax check clean. Tests
also cover the fallback outside either panel and no-op Escape with
neither visible. This is a keyboard/accessibility and state correctness
fix, not a performance claim. Native Tauri platform execution was not
tested.
