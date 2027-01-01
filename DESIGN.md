# Web screens

The official and installed Web apps use the Radix Themes workspace and existing Glass actions. Keep the three-tab navigation, single reading column, accessible labels and keyboard focus behavior. Use the same components at phone and desktop widths.

- RoomLists renders the list shell, search and filter toolbar, ordering, public cards and inbox rows. Adapt directory records before rendering. Missing public counts remain unknown. Never substitute branding for verified host identity.
- HostPath and SelectField share the host, room and sort controls. In documents that disallow dynamic styles, NativePickers uses the OS menu over the shared trigger. Preserve each server's content security policy.
- RoomHeader, ChatPanel, ChatBubble and ComposerLine provide the conversation layout. Keep encrypted history, delivery, permissions and account state in the respective adapters.
- SettingsMenu and SettingsGroup share the settings layout. SettingsRow and PreferenceRow use the host's supported actions.
- DirectoryBrand and ListHeader share the service name, mark size and action placement. Keep local branding and show actions only when the corresponding capability is available.
- Use PublicGuestForm inside Modal for browser guest creation. Show the actual destination, public visibility and device ownership notice. JoinActions offers sign-in alongside guest participation where allowed.
- SignInMethods uses Modal, the existing Radix-based GlassButton and Lucide controls on both origins. Keep sign-in and account creation separate. Use one field per step with directional motion, reduced-motion support and focus restoration. Keep AccessForm for account actions and PasskeySettings for credentials. Render the methods the current site offers. Keep the sign-in passkey distinct from the deletion check and history PIN. IndependentRecovery reuses PinField and GlassButton under SettingsPage.
- BrowserDM uses the shared DM toolbar, EmptyState, GlassButton and the same inbox and conversation components on both sites. Guest activation is explicit and separate from sign-in. Show GuestRequests in the ID dialog and account privacy settings. Transfer to a new passkey is a separate SignInMethods step. Registered users enter DMPin before the inbox. Never show a decrypted preview behind it.
