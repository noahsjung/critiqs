---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

New projects now default to **Your organization only**, so only members of the project's organization can read feedback, download captures or mockups, or post comments until invited. Existing projects without a stored setting keep working as **Anyone signed in with the link**. Project owners can switch any project to **Anyone signed in with the link** in Project setup, or pass `reviewAccess: "anyone"` when creating a project through the backend API.
