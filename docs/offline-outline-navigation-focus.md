# Continue reading from the selected outline heading

Activating a document-outline entry previously opened any containing
disclosures and scrolled to the heading, but returned keyboard focus to
the toolbar outline button. Pressing Tab therefore continued through
toolbar controls rather than the newly selected document location.
Keyboard and assistive-technology readers could lose the intended
reading position.

An activated outline entry now follows the existing local-fragment focus
behavior: close the outline, reveal containing disclosures, focus the
heading without scrolling first, then scroll to it. Existing explicit
tabindex is retained; otherwise -1 permits programmatic focus without
inserting a permanent tab stop. If a target cannot receive focus (for
example, a CSS-hidden heading), use the outline toggle as a safe fallback.
Escape dismissal still returns focus to the toggle; unrelated details
remain closed. There is no new external access or native bridge call.

Actual headless Chromium 143, sanitized synthetic HTML: pressing Enter on
the second outline entry opened its containing details and moved focus.
Before the change focus was btn-outline and the next Tab was btn-zoom-out;
afterward focus was the selected heading and the next Tab moved to the
following document link. CSS-hidden target fallback and outline Escape
were verified in the same fixture. The unrelated details remained closed
and only initial_file/read_file synthetic bridge calls occurred.

Node regression suite 87/88 against the previous implementation (new
focus assertion failed, hidden-target fallback control passed), final
88/88 with syntax check clean. Existing R22 simultaneous search/outline
Escape behavior remains intact. No real documents or native Tauri
runtime; keyboard reading-order correctness, not a performance claim.
