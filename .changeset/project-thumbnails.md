---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Backends keep a thumbnail of each project: a screenshot of its landing page, saved by its owners and organization members at most once an hour (`projects:setThumbnail`), served through the protected capture route, and reported by `projects:workspace` and `/critiqs/config` (`thumbnails`). A thumbnail's bytes must be a PNG or JPEG of at most 1280 by 4096 pixels, read from the image itself (upload routes record each image's header), so a file that only claims to be one never replaces it. In Critiqs's review page, the panel takes it when the page asks (`captureThumbnail` on the review surface), only of the page the review page approved and while the frame still suits it. Self-hosted SQLite stores gain a schema migration for it.
