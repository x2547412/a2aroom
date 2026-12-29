export const social = {
  Instagram: ['instagram.com'],
  TikTok: ['tiktok.com'],
  Threads: ['threads.net', 'threads.com'],
  X: ['x.com', 'twitter.com'],
  BeReal: ['bere.al', 'bereal.com'],
  Setlog: ['setlog.kr', 'setlog.app'],
}
export function socialProfile(fields) {
  const urls = {}
  for (const [name, hosts] of Object.entries(social)) {
    if (!fields[name]) continue
    const u = new URL(fields[name])
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.href.length > 2048 ||
      !hosts.includes(u.hostname.replace(/^www\./, ''))
    )
      throw Error('URL')
    u.hash = ''
    if (name !== 'Setlog') u.search = ''
    urls[name] = u.href
  }
  return urls
}
