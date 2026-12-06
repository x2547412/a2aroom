import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const args = Object.fromEntries(process.argv.slice(2).map((arg) => {
  const index = arg.indexOf('=');
  return index > 2 && arg.startsWith('--') ? [arg.slice(2, index), arg.slice(index + 1)] : ['', ''];
}));
const accountId = args.account;
const databaseId = args.database;
const kvId = args.kv;
const target = args.target ?? 'production';
if (!['production', 'staging'].includes(target) || !/^[0-9a-f]{32}$/.test(accountId ?? '') || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(databaseId ?? '') || !/^[0-9a-f]{32}$/.test(kvId ?? '')) {
  console.error('Usage: node scripts/prepare-production.mjs --account=<account-id> --database=<new-d1-id> --kv=<new-kv-id> [--target=production|staging]');
  process.exit(1);
}
const staging = target === 'staging';
const access = args.access ?? (staging ? 'private' : 'public');
if (access !== 'public' && access !== 'private') throw new Error('Expected --access=public or --access=private.');
const publicAccess = access === 'public';
const hostname = staging ? 'staging.a2aroom.com' : 'app.a2aroom.com';
const counterpartPath = path.join('deploy/generated', staging ? 'wrangler.jsonc' : 'wrangler.staging.jsonc');
let counterpart;
try { counterpart = JSON.parse(await readFile(counterpartPath, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (counterpart && (counterpart.d1_databases?.[0]?.database_id === databaseId || counterpart.kv_namespaces?.[0]?.id === kvId)) {
  throw new Error('Staging and production must not share a D1 database or KV namespace.');
}
function featureFlag(name) {
  const value = args[name] ?? 'false';
  if (!['true', 'false'].includes(value)) throw new Error('Expected true or false for --' + name);
  return value;
}
const config = {
  $schema: '../../node_modules/wrangler/config-schema.json',
  name: staging ? 'a2aroom-staging' : 'a2aroom', account_id: accountId, main: '../../server/index.ts',
  compatibility_date: '2026-11-19', compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
  durable_objects: { bindings: [{ name: 'PUSH', class_name: 'PushHub' }, { name: 'DIRECTORY', class_name: 'DirectoryHub' }] },
  migrations: [{ tag: 'v1-push', new_sqlite_classes: ['PushHub'] }, { tag: 'v2-directory', new_sqlite_classes: ['DirectoryHub'] }],
  workers_dev: false, preview_urls: false,
  routes: [...(staging ? [hostname] : [hostname, 'a2aroom.com']).map(pattern => ({ pattern, custom_domain: true })),
    { pattern: staging ? hostname + '/*' : '*.a2aroom.com/*', zone_name: 'a2aroom.com' }],
  triggers: { crons: ['*/15 * * * *'] },
  observability: { enabled: true, redact_query_string: true, logs: { enabled: true, invocation_logs: false }, traces: { enabled: false } },
  assets: { directory: '../../dist/client', binding: 'ASSETS', run_worker_first: true, not_found_handling: 'single-page-application' },
  d1_databases: [{ binding: 'DB', database_name: staging ? 'a2aroom-staging' : 'a2aroom-production', database_id: databaseId, migrations_dir: '../../migrations' }],
  r2_buckets: [{ binding: 'CHAT_MEDIA', bucket_name: `a2aroom-${target}-media` }],
  kv_namespaces: [{ binding: 'OAUTH_KV', id: kvId }],
  vars: { WORK_ENABLED:featureFlag('work-enabled'), WORK_SETTLE:featureFlag('work-settle'),
    WORK_REFUND_SETTLE:featureFlag('work-refund-settle'), WORK_GUEST_REFUNDS:featureFlag('work-guest-refunds'),
    WORK_GUEST_MAX_FEE_MICRO_USD:args['work-guest-max-fee-micro-usd'] ?? '', WORK_GUEST_DAILY_FEE_MICRO_USD:args['work-guest-daily-fee-micro-usd'] ?? '0',
    WORK_GUEST_DAILY_ATTEMPTS:args['work-guest-daily-attempts'] ?? '0',
    WORK_CHAIN:staging?'84532':'8453', ...(args['work-rpc-url']?{WORK_RPC_URL:args['work-rpc-url']}:{}),
    ...(args['work-facilitator-url']?{WORK_FACILITATOR_URL:args['work-facilitator-url']}:{}), EXTRACTION_JOB:featureFlag('extraction-job'), EXTRACTION_DISPLAY:featureFlag('extraction-display'),
    EXTRACTION_RECOMMEND:featureFlag('extraction-recommend'), DIRECTORY_EMBED_PARENT: 'https://foldline-studio.2f34af6fbca4.workers.dev', ENVIRONMENT: 'production', PRIVATE_BETA: String(!publicAccess), PUBLIC_ACCESS: String(publicAccess), OWNER_ACCOUNT: 'takatoshi', PUBLIC_ORIGIN: `https://${hostname}`, ...(staging ? {} : { DIRECTORY_ORIGIN: 'https://a2aroom.com' }) },
};
await mkdir('deploy/generated', { recursive: true });
const destination = path.join('deploy/generated', staging ? 'wrangler.staging.jsonc' : 'wrangler.jsonc');
await writeFile(destination, JSON.stringify(config, null, 2) + '\n');
console.log(`Prepared ${destination} for the ${target} target (${access} access).`);
