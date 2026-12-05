# Translation shimmer with hidden message text

While translation is pending, an inline wrapper around the message body uses `visibility: hidden`. The original line breaks and mentions still determine the bubble size. The shimmer fills the rounded bubble. Stickers, attachments, sender information and translation controls retain their existing presentation. On completion the bubble lays out the translated text normally.

The bubble retains `aria-busy` and the translation control retains its polite live announcement. An actionable bubble has an explicit accessible name during translation, when its text is hidden. Reduced motion displays a stationary highlight.

## Browser measurements

Local Chrome exercised the public preview and the signed-in sender view against a local Worker with a controlled translation response. Each screenshot captures the highlight at the midpoint of its cycle.

| Viewport | Bubble | Original width × height (CSS px) | Pending width × height (CSS px) | Screenshot |
| --- | --- | --- | --- | --- |
| 390 px | Incoming | 298 × 149.95 | 298 × 149.95 | [Light theme](2026-12-05-translate-shimmer-v2-screens/390-incoming-light.png) |
| 390 px | Outgoing | 296.83 × 149.95 | 296.83 × 149.95 | [Dark theme](2026-12-05-translate-shimmer-v2-screens/390-outgoing-dark.png) |
| 1200 px | Incoming | 540 × 99.17 | 540 × 99.17 | [Light theme](2026-12-05-translate-shimmer-v2-screens/1200-incoming-light.png) |
| 1200 px | Outgoing | 540 × 99.17 | 540 × 99.17 | [Dark theme](2026-12-05-translate-shimmer-v2-screens/1200-outgoing-dark.png) |

All four cases had zero change in width and height when entering the pending state. Chrome reported empty rendered bubble text and hidden mentions while retaining the original characters in the DOM. In both themes the computed shimmer dimensions matched the bubble. Reduced motion disabled the animation and kept the text hidden.

A failed request and a cancelled consent dialog each restored the original. Success displayed the translation. Switching from the translation to the original and back used the cached result without a further request. Accessibility checks covered the browser role, accessible name, busy state and live-region markup. Physical devices and screen-reader speech were not tested.

## Release verification

Changes are in `client/MessageTranslation.tsx`, `client/App.tsx`, `client/styles.css` and the translation note in `DESIGN.md`. The local development and public source trees each passed 57/57 tests, TypeScript, Vite and the Wrangler dry-run in `npm run build`. The public verification used an isolated copy of the staged public tree and local dependencies. No production API call, deployment, database change or push was performed.
