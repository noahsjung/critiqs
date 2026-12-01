---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

A project's owners can replace its thumbnail with an image of their own: **Change thumbnail…** in a project's More menu on the Projects page uploads a PNG, JPEG, or WebP, scaled in the browser to a JPEG of at most 1280 px wide and 500 KB (drawn smaller when a detailed image needs it; one the browser can't read says so), and **Use automatic** goes back to a picture of the landing page. A saved thumbnail records where it came from (`source`, `auto` or `custom`), which `projects:workspace` reports; `projects:setThumbnail` takes `source: "custom"` from owners only, with the same checks on the image's bytes (no SVG, GIF, or anything else that isn't a PNG or JPEG) and a limit of 10 per project an hour, and `projects:resetThumbnail` removes a custom one and deletes its file. While a custom thumbnail is set, the backend refuses automatic ones and the panel counts it as fresh, so it takes none. A thumbnail's address in `projects:workspace` now changes with its stored file (`v=` in place of `at=`), so one replaced within the same millisecond still loads. `/critiqs/config` reports `customThumbnails`. Self-hosted SQLite stores gain a schema migration for it.
