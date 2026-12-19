---
"critiqs": minor
"critiqs-react": minor
---

Add BYO Local AI subscription support (`CritiqsLocalAiBridge` on `<Critiqs />` / `mountCritiqs`, client-assisted Local AI search, mockup, and ticket draft flows gated on additive `localAi: true` in `/critiqs/config`, and the Local AI section in `YourAiDialog`). Backends without `localAi: true` and browser-only sessions stay unchanged.
