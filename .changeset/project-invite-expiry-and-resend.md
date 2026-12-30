---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Unused project invitations expire seven days after the last send. Organization admins can resend an invitation before or after it expires. An expired project invitation no longer grants access or adds a private review address to an organization email. Organization invitations keep their existing behavior.

Stop older self-hosted servers before upgrading a shared SQLite or Postgres database. SQLite schema 31 and Postgres schema 7 retire the old project invitation table name. Existing invitations keep their original deadline, and older app clients continue to work.
