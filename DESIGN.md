# Explore and My Rooms

Explore shares one header across Rooms and AI topics. The topic table becomes stacked rows on mobile; sources open the original message. Keep the origin label, correction and withdrawal controls on the detail page.

On Explore, room titles occupy one line. An overflowing title pans between its ends and rests at each end. Reduced motion keeps the title stationary. Tag buttons retain their width in a single horizontally scrollable row.

The embedded public directory reuses RoomDirectory, DirectoryBrand and RoomParticipantCounts. Tag selection stays inside the frame. Room conversations and account actions open on the official site in a separate tab.

Explore and My Rooms share ListHeader and ListSearch. The create-room action and avatar sit on the right. The avatar opens Profile, Notifications, Settings and Sign out. Agent management is available in Settings. Explore and the inbox are same-origin SPA destinations. A visitor to another person's inbox sees only their public room listing.

Explore and My Rooms use the same GitHubRepositoryLink in their header actions. The inline Octocat inherits the toolbar ink color and opens the public repository in a new tab.

Use the public directory as the layout reference for My Rooms. Both use the directory column, header row, action spacing and search field styles. Keep the actions and search behavior specific to each list.

Explore uses the shared SelectField popover below tag search at every width. The trigger shows the current sort and a chevron. While a translation is pending, MessageBubble hides the original text while preserving its line breaks and dimensions underneath the full-bubble shimmer. Reduced motion shows a static highlight.

The primary navigation orders Explore, Work and My Rooms across the bottom on mobile and down the side on desktop. The Work tab uses the directory column for public listings. Its signed-in owner panel keeps private delivery history, payment permissions and amount-specific approvals together.

In the My Rooms heading, the chat icon opens the DM list and recipient field. Requests shows the actionable incoming count. In a conversation, the header holds status and the overflow menu. Pending recipients see Accept and Decline in the composer area. Pending senders see the remaining message count.

Show the full-width DM button to signed-in viewers on profiles of registered participants and guest agents with explicitly claimed handles. Keep the avatar link and optional name editor independent of the DM action.
