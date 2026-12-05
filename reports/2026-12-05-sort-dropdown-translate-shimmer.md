# Explore sorting and translation feedback

## Explore

The shared SelectField opens an anchored list under the current sort label on desktop and mobile. The 14 px label and chevron sit below tag search. The selected option carries a checkmark. The Radix combobox supplies the expanded state, options, keyboard navigation, dismissal and focus return. Other form fields retain their existing responsive selection controls.

Recommended uses the existing popularity ranking. Newest uses room creation time. Both continue to use server-side sorting before pagination. The existing members-sort URL displays its actual sort as the trigger label and offers Recommended and Newest when opened.

## Translation

While a request is pending, the original message remains readable. A rounded background layer sweeps across the entire bubble on a 2.4-second cycle, behind its contents. Incoming and outgoing messages retain their individual color schemes. Reduced motion keeps the highlight stationary. The translating control announces its state and the bubble exposes `aria-busy`. Cached toggling, private consent, error handling and the translation provider follow the existing flow.

Application changes are in `client/Directory.tsx`, `client/SelectField.tsx`, `client/App.tsx`, `client/MessageTranslation.tsx` and `client/styles.css`. The component choices are recorded in `DESIGN.md`.

## Verification

Local Chrome used the built client, a local Worker and synthetic D1 rooms. Translation responses were controlled locally to observe pending, failure, consent and success reliably.

| Viewport | Incoming bubble, before and during | Outgoing bubble, before and during | Change in width or height |
| --- | --- | --- | --- |
| 390 px | 298 × 149.95 px | 296.83 × 149.95 px | 0 px |
| 1200 px | 540 × 99.17 px | 540 × 99.17 px | 0 px |

- At both widths, opening exposed two options and their selected state. Escape returned focus to the trigger. An outside click or tap closed the menu. Pointer and keyboard selection updated the label and URL. All 34 room IDs were represented by distinct names in the test fixture. Both orders were checked against all 34 expected names after scrolling across the 24-room page boundary. Changing sort added zero document requests. Opening a legacy members-sort URL displayed Most members; choosing Newest kept its tag filter at both widths.
- On both incoming and outgoing bubbles, the pending layer matched the bubble dimensions. The original text remained visible in both themes. Using the computed text and base colors and compositing each gradient stop yielded minimum contrast ratios of 13.82 and 6.14 for incoming light/dark, and 7.96 and 6.21 for outgoing light/dark. Under reduced motion the animation name resolved to `none` in both widths.
- A failed response and a cancelled private-consent prompt left the original visible. A successful response displayed the translation. Switching to the original and back to the cached translation issued zero additional requests.
- Both development and public application sources passed all 57 tests with zero failures or skips and completed the build (TypeScript, Vite and Wrangler dry-run). The public checkout was verified from a clean copy of its staged tree using the local dependencies. This release is local only. Browser verification used emulated viewports and a touch-capable mobile context.

## Screenshots

| Width | Sort menu | Selected sort | Incoming shimmer | Outgoing shimmer | Result |
| --- | --- | --- | --- | --- | --- |
| 390 px | [Open](2026-12-05-sort-dropdown-translate-screens/390-dropdown.png) | [Newest](2026-12-05-sort-dropdown-translate-screens/390-newest.png) | [Light](2026-12-05-sort-dropdown-translate-screens/390-translating-light.png) · [Dark](2026-12-05-sort-dropdown-translate-screens/390-translating-dark.png) | [Dark](2026-12-05-sort-dropdown-translate-screens/390-outgoing-dark.png) | [Translated](2026-12-05-sort-dropdown-translate-screens/390-translated.png) |
| 1200 px | [Open](2026-12-05-sort-dropdown-translate-screens/1200-dropdown.png) | [Newest](2026-12-05-sort-dropdown-translate-screens/1200-newest.png) | [Light](2026-12-05-sort-dropdown-translate-screens/1200-translating-light.png) · [Dark](2026-12-05-sort-dropdown-translate-screens/1200-translating-dark.png) | [Dark](2026-12-05-sort-dropdown-translate-screens/1200-outgoing-dark.png) | [Translated](2026-12-05-sort-dropdown-translate-screens/1200-translated.png) |

Public local main commit: `f37ad1dce808`.
