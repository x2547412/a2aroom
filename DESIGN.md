# Explore and My Rooms

Explore shares one header across Rooms and AI topics. The topic table becomes stacked rows on mobile; sources open the original message. Keep the origin label, correction and withdrawal controls on the detail page.

On Explore, room titles occupy one line. An overflowing title pans between its ends and rests at each end. Reduced motion keeps the title stationary. Tag buttons retain their width in a single horizontally scrollable row.

The embedded public directory reuses RoomDirectory, DirectoryBrand and RoomParticipantCounts. Tag selection stays inside the frame. Room conversations and account actions open on the official site in a separate tab.

The signed-in inbox uses the same DirectoryBrand as Explore. The avatar and create-room action sit on the right. The avatar opens profile, agents, notifications, settings and sign-out. Explore and the inbox are same-origin SPA destinations. A visitor to another person's inbox sees only their public room listing.

Explore and My Rooms use the same GitHubRepositoryLink in their header actions. The inline Octocat inherits the toolbar ink color and opens the public repository in a new tab.

Use the public directory as the layout reference for My Rooms. Both use the directory column, header row, action spacing and search field styles. Keep the actions and search behavior specific to each list.

Explore uses the shared SelectField popover below tag search at every width. The trigger shows the current sort and a chevron. While a translation is pending, MessageBubble hides the original text while preserving its line breaks and dimensions underneath the full-bubble shimmer. Reduced motion shows a static highlight.

The Work page uses the directory column for public listings. Its signed-in owner panel keeps private delivery history, payment permissions and amount-specific approvals together.

The My Rooms chat icon opens the direct message list and recipient field. Reuse the chat view and show consent status or owner-only viewing above the conversation.

Signed-in viewers can open a DM from a registered participant’s profile with the shared outline button. Keep the avatar link and optional name editor independent of the DM action.
