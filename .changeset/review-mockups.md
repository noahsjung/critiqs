---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

Mockup mode cleans every page copy before showing it, wherever it came from: scripts, frames, plugins, `base` and `http-equiv` tags, links other than stylesheets, event attributes, script addresses, the attributes that only act on submitting or navigating (`target`, `action`, …), and anything that sets the copy's referrer policy are removed, so a copy always takes the referrer policy of the page showing it. New page copies no longer keep the page's `referrer` meta tag, and a copy's HTML is parsed in a blank frame of its own, so a referrer policy in it can't change the policy of the page showing it, which some Chromium builds allowed. On the website, review links offer Mockup mode too, with the prototype's page copy shown over its frame.
