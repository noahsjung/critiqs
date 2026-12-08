---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

New Critiqs projects now default to **Your organization only** (`reviewAccess: "organization"`) across both Convex (`projects:create`) and the self-hosted server (`operations.createProject` / HTTP `createProject`), blocking signed-in non-members with only a project ID from reading threads, captures, mockups, or posting feedback until invited or opened by a project owner. Existing projects stored without `reviewAccess` (or set to `"anyone"`) keep their existing `"anyone"` behavior, and `"anyone"` remains available both as an explicit optional `reviewAccess` argument on create and via **Who can review** in Project setup.
