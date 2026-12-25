---
critiqs: patch
critiqs-react: patch
critiqs-rails: patch
critiqs-django: patch
critiqs-flask: patch

---

Show Critiqs one round trip sooner on pages that set `requireProjectId`: it now asks the backend for its settings and the project's status at the same time, instead of one after the other. Both requests stop when Critiqs is removed, or when its project or backend changes.
