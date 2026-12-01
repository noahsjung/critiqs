---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

The page layer reports a new page address as soon as the app changes it, through the browser's Navigation API (`pushState`, `replaceState`, going back or forward, a new fragment), instead of noticing `pushState` and `replaceState` only at its next check every 500 ms. A live project thumbnail is no longer saved from another page when an app changes only its address and comes back between two checks while the thumbnail is taken. Where a browser lacks the Navigation API, going back or forward and a new fragment are reported at once and `pushState` and `replaceState` are still noticed by checking. Nothing on the host's page is replaced, and panels and page layers of other versions keep working together: the messages between them are unchanged.
