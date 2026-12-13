---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

Fix automatic captures failing after 10 seconds on pages with a lazy-loaded image out of view or a `<video preload="none">`, whether or not it has played. Captures no longer wait for media the page itself hasn't loaded: a video without a frame shows its poster, or an empty box, as the page does.
