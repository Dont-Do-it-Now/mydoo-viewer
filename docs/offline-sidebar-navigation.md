# Recoverable explorer navigation failures

A current folder or drive listing failure formerly sent its error to the
document viewer, replacing an already-open document and discarding its
find ranges/outline despite keeping the current file and stamp. The
unchanged stamp could then prevent automatic restoration. Home and parent
lookups could reject without a handled navigation error. At startup an
optional parent-folder lookup delayed or prevented opening the requested
document.

Navigation errors now appear in a bounded, text-only sidebar status with
a screen-reader live-region role. Failed lookup/list requests preserve the
last successful listing and the current document, search state, and scroll
context. Successful navigation clears the status, and old responses cannot
overwrite the latest navigation status. Startup document opening proceeds
independently of its optional explorer lookup; newer file/folder selections
still win. Document read/conversion failure handling remains separate.

Verification: Node 24.24.0, exact production frontend logic executed in
the existing synthetic VM DOM/IPC harness. Original 60/68 → candidate
68/68; syntax check clean. Eight new tests reproduce the original errors,
confirm preserved document/list/search ranges and recovery, reject stale
errors, verify startup parent failure and newer selection, and validate
the sidebar status markup. In 100 synthetic folder failures after one
successful document read, measured document text/HTML writes attributable
to failure dropped from 100 to zero (total count 102 → 2, including
initial loading/render); candidate retained one original read_file call.
This is a UI-state/rewrite count rather than a measured native render
latency claim.

No real files were read, no Tauri build or deployment was triggered.
Native browser/accessibility/rendering behavior is not claimed by the VM
tests.
