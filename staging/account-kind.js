// Local test fixtures also use short google: identifiers. Hosted email
// identities must be issued by the authenticated account adapter.
export const isAccount=value=>value?.startsWith('google:') ||
  (typeof value==='string' && /^(?:mailid|passid):[\w-]{43}(:[0-9a-f-]{36})?$/.test(value))
