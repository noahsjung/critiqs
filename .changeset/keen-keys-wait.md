---
"critiqs-react": patch
"critiqs": patch
"critiqs-rails": patch
"critiqs-django": patch
"critiqs-flask": patch
---

For the browser extension: the panel can draw the screens that take an API key or a tracker token somewhere the reviewed page can't reach (a surface's `secretScreens`), and its dialogs wait there, saying Finish in the Critiqs window, until that screen is saved or closed. Installs, which set nothing new, show those screens in their dialogs exactly as before.
