---
critiqs: patch
critiqs-react: patch
critiqs-django: patch
critiqs-flask: patch
critiqs-rails: patch
---

Automatic captures keep a short page's resolved viewport background color below its content (including translucent `<html>` or `<body>` backgrounds without double-painting) and encode as pixel-exact lossless WebP (`VP8L`) when the browser supports it and the result is smaller than PNG, falling back to exact PNG otherwise.
