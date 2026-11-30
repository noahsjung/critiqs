---
"critiqs-react": patch
"critiqs": patch
"critiqs-rails": patch
"critiqs-django": patch
"critiqs-flask": patch
---

For the browser extension, which now draws Critiqs on the reviewed page: the panel's surface can hide and show Critiqs as Ctrl or Cmd + \ does; a thread records that it came from the extension only when the extension's surface says so; with trusted events only, events a page's script makes up change nothing and a tracker's sign-in form stays inside Critiqs; a screenshot supplied from outside the page is kept on pages that animate, unless the page scrolled or the commented element moved; and a guard on edits can be told each time Critiqs sets a text field itself, and then the mention field is read from Critiqs's own record of what the person entered, never back from the page. Installs, which capture from the page itself, behave as before.
