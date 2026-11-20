import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const target = process.argv[2] ?? 'production';
if (!['production', 'staging'].includes(target) || process.argv.length > 3) {
  console.error('Usage: node scripts/approve-device-login.mjs [production|staging] < code-from-stdin');
  process.exit(1);
}
const staging = target === 'staging';
const configPath = staging ? 'deploy/generated/wrangler.staging.jsonc' : 'deploy/generated/wrangler.jsonc';
const config = JSON.parse(await readFile(configPath, 'utf8'));
const worker = staging ? 'a2aroom-staging' : 'a2aroom';
const origin = staging ? 'https://staging.a2aroom.com' : 'https://takatoshi.a2aroom.com';
const db = config.d1_databases?.[0];
if (config.name !== worker || config.vars?.PUBLIC_ORIGIN !== origin || config.vars?.PRIVATE_BETA !== 'true' ||
    config.vars?.OWNER_ACCOUNT !== 'takatoshi' || db?.database_name !== `a2aroom-${target}` ||
    !/^[0-9a-f-]{36}$/.test(db?.database_id ?? '')) {
  throw new Error('The configuration does not match the owner-only target.');
}
let input = '';
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) { input = line; break; }
process.stdin.pause();
const code = input.replace(/[\s-]/g, '').toUpperCase();
if (!/^[0-9A-F]{12}$/.test(code)) throw new Error('Invalid device code.');
const codeHash = createHash('sha256').update(code).digest('hex');
const now = Date.now();
const sql = `UPDATE device_login_requests SET approved_user_id = (SELECT id FROM users WHERE account_name = 'takatoshi')
  WHERE user_code_hash = '${codeHash}' AND expires_at > ${now} AND consumed_at IS NULL AND approved_user_id IS NULL
    AND EXISTS (SELECT 1 FROM users WHERE account_name = 'takatoshi') RETURNING created_at, expires_at`;
const result = spawnSync('./node_modules/.bin/wrangler', ['d1', 'execute', db.database_id, '--remote', '-c', configPath, '--command', sql, '--json'], {
  encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
});
if (result.status !== 0) throw new Error('Could not approve the device request.');
const rows = JSON.parse(result.stdout)?.[0]?.results;
if (!Array.isArray(rows) || rows.length !== 1) throw new Error('No matching pending request exists, or the code has expired.');
console.log(`Approved one pending device request in ${target}.`);
