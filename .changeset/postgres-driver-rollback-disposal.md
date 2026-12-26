---
"critiqs": patch
"critiqs-react": patch
---

Keep healthy pooled Postgres connections after application errors roll back cleanly, and drop connections when `ROLLBACK` fails or a transport/fatal connection error occurs.
