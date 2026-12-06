---
"critiqs": patch
"critiqs-react": patch
"critiqs-rails": patch
"critiqs-django": patch
"critiqs-flask": patch
---

Consolidate 17 hand-rolled base64url encoders and decoders across packages into shared `@critiqs/core` helpers that handle large byte buffers safely and validate base64url strictly.
