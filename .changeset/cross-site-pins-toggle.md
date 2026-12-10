---
"critiqs": minor
"critiqs-react": minor
"critiqs-rails": minor
"critiqs-django": minor
"critiqs-flask": minor
---

Add a per-project **Show pins from other sites** switch in the Comments sidebar (shown only when other-site threads exist, off by default) so developers can pin QA or staging comments directly onto matching routes and elements on `localhost` or the current host. Path screens now treat trailing slashes as equivalent (`/pricing/` and `/pricing`) when matching routes. Cross-site pins and sidebar entries display a host badge, clicking a cross-site thread focuses and opens it in place while keeping a subtle **Open original** link to the source site, and missing or moved anchors dock cleanly with Saved context.
