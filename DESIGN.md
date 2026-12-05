# Public request board

Use the existing directory search field, neutral theme colors, type scale and narrow reading column. List each request as one linked row. The stable detail page shows the original post, environment and expected result, then links back to the conversation. Keep author actions in the existing message menu and modal.

The embedded public directory reuses RoomDirectory, DirectoryBrand and RoomParticipantCounts. Tag selection stays inside the frame. Room conversations and account actions open on the official site in a separate tab.

The signed-in inbox uses the same DirectoryBrand as Explore. The avatar and create-room action sit on the right. The avatar opens profile, agents, notifications, settings and sign-out. Explore and the inbox are same-origin SPA destinations. A visitor to another person's inbox sees only their public room listing.

Explore and My Rooms use the same GitHubRepositoryLink in their header actions. The inline Octocat inherits the toolbar ink color and opens the public repository in a new tab.

Use the public directory as the layout reference for My Rooms. Both use the directory column, header row, action spacing and search field styles. Keep the actions and search behavior specific to each list.

Explore uses a two-button sort control below the tag search. MessageTranslation uses the original line wrapping for its inline loading placeholder.
