---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

Keep host popovers and dropdowns open when interacting with Critiqs and capture full-screen comment screenshots at pick time.

- Critiqs's shadow root now stops bubble-phase propagation of `pointerdown`, `pointerup`, `mousedown`, `mouseup`, `click`, `dblclick`, `contextmenu`, `focusin`, and `focusout` after Critiqs handles them, so interacting with Critiqs UI no longer trips host `document`/`window` outside-click or focusout listeners.
- Non-text toolbar controls (Comment, Browse, Sidebar, Mockup, Collapse, and the drag handle) preserve host focus on `mousedown`, and entering Comment mode no longer blurs `document.activeElement`, keeping blur/focusout-dismissed popovers open whether triggered from the toolbar or with `C`.
- The toolbar Comment button surfaces the `C` shortcut keycap on pointer devices alongside its `title` tooltip.
- Full-screen comment screenshots now start capturing as soon as an element is picked (before the composer takes focus), preserving open host popovers in the captured image while keeping the full-screen framing unchanged; submitting awaits any in-flight capture and canceling, pressing Escape, navigating, or re-picking discards stale captures.
