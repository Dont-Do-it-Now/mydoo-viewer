# Navigate the outline without opening intermediate sections

The outline already opens at the current reading heading and activating a
heading transfers keyboard focus into the document. In a long outline,
keyboard readers could only Tab one entry at a time; arrow keys and
Home/End scrolled the outline rather than moving its focused heading.

While focus is in an open outline, Up/Down now move to the adjacent
entry; Home/End focus the first/last entry. Boundaries clamp. The native
button Tab sequence and Enter/Space activation are retained. Moving
focus alone never changes the current reading marker, selected document
heading, search state or viewer scroll. Modifier shortcuts and IME
composition are not intercepted, and other controls are unaffected.
The outline toggle tooltip lists the shortcuts. Sibling/first/last
element references avoid rebuilding or traversing the list per keystroke.

Feature comparison: [VS Code's documented outline navigation](https://code.visualstudio.com/docs/editing/getting-started/tips-and-tricks)
provides rapid navigation among symbols in a document. The
[W3C APG disclosure navigation example](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/examples/disclosure-navigation/)
demonstrates optional arrow and boundary keys while retaining ordinary
Tab navigation. The reader uses its existing native buttons and a
small independent implementation; no external source code was copied.
This does not claim assistive-technology certification.

Actual headless Chromium 143 on a sanitized synthetic document with
120 headings: baseline ArrowDown and End left focus on Section 000;
afterward they focused Section 001 and Section 119 respectively. End
scrolled the outline to 3159px while the document scroll and existing
aria-current remained unchanged. Home and boundary clamping, native
Tab, then Enter into Section 119 verified. Only inert initial_file and
read_file bridge calls; no real document or network request.

Node regressions 88/89 before the change, final 89/89 syntax clean.
Existing R23 heading activation focus and R22 Escape behavior retained.
Tests also cover modifier/IME/other-control no-op and unchanged reading
marker. Not a native Tauri or screen-reader runtime validation.
