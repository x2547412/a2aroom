# Explore room titles and tags

Explore keeps both the title and the tag strip to one line. Tag buttons retain their natural width. The strip scrolls with a horizontal touch gesture or trackpad/wheel input, and keyboard focus brings an offscreen tag into view. Selecting a tag continues to filter the directory.

A ResizeObserver compares the natural width of the title with the space left beside the room's access label. An overflowing title scrolls continuously left at 24 CSS pixels per second. A second copy follows the first after a 32-pixel gap. When the copy reaches the starting position, the track repeats. The copy is hidden from assistive technology. A fitting title stays still. Resizing the viewport recalculates overflow. Reduced motion keeps the title at the start; its full text remains the accessible link name.

## Scope

Explore uses RoomDirectory in `client/Directory.tsx`. The new title renderer is `client/ExploreRoomTitle.tsx`; `client/styles.css` defines the single-row layout and motion. The card-wide room link, access label, chevron and tag buttons retain their functions. My Rooms uses RoomInbox and the separate room rows in `client/RoomList.tsx`, which already use a static, ellipsized title. The embedded directory shares RoomDirectory but retains its existing wrapping layout. Only the regular Explore list opts into the new styles. The UI convention is recorded in `DESIGN.md`.

## Original browser checks (before the marquee correction)

Local Chrome ran the built app against a local Worker and D1. The sample included the reported English title, a longer Japanese title, a short title and a room with five long tags. Measurements use CSS pixels.

| Viewport | Visible tag width / content width | Tag height / lines | Title line height | Original pan distance | Card height throughout |
| --- | --- | --- | --- | --- | --- |
| 390 px | 318 / 860 | 26 / 1 | 22.94 | 549.45 | 114.03 |
| 1200 px | 594 / 860 | 26 / 1 | 22.94 | 273.45 | 114.03 |

- At both sizes the Japanese title moved automatically. Sampling its two endpoints exposed the entire title; sampling either side of the repeat boundary showed the same starting position. The short title had no animation.
- “a2aroom Development & Proposals” scrolled at 390 px and fit without motion at 1200 px. Resizing an already loaded page changed its overflow state in both directions.
- Mobile touch swiping and desktop horizontal wheel input moved the tag strip. All five buttons shared one vertical position, and none shrank. The final tag could be focused and selected to filter the list. The page acquired no horizontal overflow. Moving the title and scrolling the tags did not change the card or heading bounds.
- Emulating reduced motion stopped the animation and removed the title transform at both widths. Testing used emulated viewports in Chrome.

| Width | Title and tags at the start | Title and tags at the far end |
| --- | --- | --- |
| 390 px | [Start](2026-12-05-explore-list-screens/390-start.png) | [End](2026-12-05-explore-list-screens/390-end.png) |
| 1200 px | [Start](2026-12-05-explore-list-screens/1200-start.png) | [End](2026-12-05-explore-list-screens/1200-end.png) |

Both viewport checks also opened My Rooms and the embedded directory, confirming their existing ellipsis and wrapped tag styles respectively. Both development and public application trees passed all 57 tests and completed TypeScript, Vite and Wrangler dry-run via `npm run build`. Public verification used an isolated copy of its staged tree and the installed local dependencies. Public local main commit: `90f711ca4e4d`. No push or deployment was performed.

## One-way marquee correction

The owner clarified that overflowing titles should move continuously to the left. This revision replaces the original back-and-forth motion. It updates the title component, its motion styles and the Explore design note.

Local Chrome rendered the built app with the same fixture. During live playback the long Japanese title moved about 6 px to the left in 250 ms. Sampling the rendered position at quarter-cycle intervals across two cycles showed successive leftward steps of 202.86 px. Each cycle covered 811.45 px in 33.81 seconds. To check continuity, we compared the duplicate's position 0.01 ms before the repeat with the original's position 0.01 ms after it.

| Viewport | Position difference across repeat | Title height / card height | Start | Tail followed by next copy |
| --- | --- | --- | --- | --- |
| 390 px | < 0.001 px | 22.94 / 114.03 px | [Start](2026-12-05-explore-list-screens/390-marquee-start.png) | [Repeat](2026-12-05-explore-list-screens/390-marquee-repeat.png) |
| 1200 px | < 0.001 px | 22.94 / 114.03 px | [Start](2026-12-05-explore-list-screens/1200-marquee-start.png) | [Repeat](2026-12-05-explore-list-screens/1200-marquee-repeat.png) |

Both widths kept the card and title bounds stable. The short title stayed still. The English example moved at 390 px and fit at 1200 px. Reduced motion disabled the animation and hid the duplicate. The room link exposed the title once. The five tags still occupied one 26 px row, scrolled horizontally and filtered the list when selected.

Development passed all 57 existing tests and `npm run build`. A direct run in the public checkout stalled. An isolated copy of its staged tree using the development checkout's installed dependencies passed all 57 tests and the same build, including the Wrangler dry-run. Public local main commit: `b5bc2ad95ec7`. Publication and production deployment remain with Muse.
