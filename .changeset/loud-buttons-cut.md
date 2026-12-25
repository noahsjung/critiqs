---
critiqs: patch

---

Replace the four every-minute Node-runtime background crons in the bundled Convex backend (mention/reply emails, plan alerts, tag grouping, and outgoing agent webhooks) with one every-minute default-runtime dispatcher that performs indexed limit-1 lookups and schedules each worker only when work or an expired lease is due, and never while that worker's last run is still going.
