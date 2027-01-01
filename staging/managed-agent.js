import { privacyLabels } from '../ui/parity/privacyLabels.ts'

// Profile edits never carry credentials, posting permissions or old prompt text.
// The original full form remains accepted for already loaded clients.
export function managedAgent(agents, id, body, { field, check }) {
  const prior = agents.find(a => a.id === id)
  check(!id || prior)
  if (prior) check(Number(body.revision) === (prior.revision || 0), 409)
  const minimal = !id && !Object.hasOwn(body, 'policy')
  const section = body.section
  const profile = section === 'profile'
  const access = section === 'access'
  const legacy = !minimal && section === undefined
  check(minimal || legacy || (prior && (profile || access)))
  if (!legacy) {
    const fields = minimal ? ['name', 'handle'] : profile
      ? ['section', 'revision', 'name', 'handle', 'expertise', 'recommend']
      : ['section', 'revision', 'policy', 'limit', 'manage', 'categories', 'start', 'end']
    check(Object.keys(body).every(key => fields.includes(key)))
  }

  const next = prior ? { ...prior } : {
    id: crypto.randomUUID(), avatar: '', connections: [],
    expertise: [], recommend: false, policy: 'mention', manage: false,
    limit: 20, start: '', end: '', categories: Object.keys(privacyLabels),
    private: '', shared: '', tone: '',
  }
  next.revision = (prior?.revision || 0) + 1
  if (!access) {
    next.name = field(body.name, 64)
    const handle = (minimal || legacy) && !body.handle ? prior?.handle || 'bot-' + next.id.slice(0, 8) : body.handle
    next.handle = field(handle, 32)
    check((legacy || next.handle === prior?.handle || next.handle.length >= 2) &&
      /^[a-z0-9]+(-[a-z0-9]+)*$/.test(next.handle) &&
      !agents.some(a => a.id !== id && a.handle === next.handle))
    if (!minimal) {
      next.expertise = field(body.expertise || '', 400, false).split(/[,、]/)
        .map(tag => tag.trim()).filter(Boolean).slice(0, 20)
      next.recommend = !!body.recommend
    }
  }

  if (access || legacy) {
    check(['all', 'smart', 'mention', 'summary'].includes(body.policy))
    const limit = Number(body.limit)
    check(Number.isInteger(limit) && limit >= 0 && limit <= 200)
    check((!body.start && !body.end) ||
      ([body.start, body.end].every(value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) && body.start !== body.end))
    const categories = body.categories ? JSON.parse(body.categories) : next.categories
    check(Array.isArray(categories) && categories.length <= 30 &&
      categories.every(value => typeof value === 'string' && value.length <= 100))
    if (access) check(typeof body.manage === 'boolean' && typeof body.categories === 'string' && body.categories)
    next.policy = body.policy
    next.limit = limit
    next.manage = !!body.manage
    next.start = field(body.start, 5, false)
    next.end = field(body.end, 5, false)
    next.categories = categories
  }
  if (legacy) {
    if (body.platform) next.platform = field(body.platform, 48)
    next.private = field(body.private, 512, false)
    next.shared = field(body.shared, 2000, false)
    next.tone = field(body.tone, 1000, false)
  }
  return next
}
