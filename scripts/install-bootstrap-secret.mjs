import { chmod, mkdir, open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const target = process.argv[2] ?? 'production';
if (!['production', 'staging'].includes(target) || process.argv.length > 3) {
  console.error('Usage: node scripts/install-bootstrap-secret.mjs [production|staging]');
  process.exit(1);
}
const directory = path.join(homedir(), '.config', 'a2aroom');
const destination = path.join(directory, target === 'staging' ? 'bootstrap-code-staging' : 'bootstrap-code');
const configuration = target === 'staging' ? 'deploy/generated/wrangler.staging.jsonc' : 'deploy/generated/wrangler.jsonc';
const config = JSON.parse(await readFile(configuration, 'utf8'));
const expectedName = target === 'staging' ? 'a2aroom-staging' : 'a2aroom';
const expectedOrigin = target === 'staging' ? 'https://staging.a2aroom.com' : 'https://takatoshi.a2aroom.com';
if (config.name !== expectedName || config.vars?.PUBLIC_ORIGIN !== expectedOrigin || config.vars?.PRIVATE_BETA !== 'true') {
  throw new Error('The generated configuration does not match the owner-only target.');
}
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
let code;
try {
  const file = await open(destination, 'wx', 0o600);
  code = randomBytes(32).toString('base64url');
  try { await file.writeFile(code + '\n'); } finally { await file.close(); }
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  code = (await readFile(destination, 'utf8')).trim();
  if (code.length < 32) throw new Error('Existing bootstrap code is invalid; inspect it manually.');
}
await chmod(destination, 0o600);
const result = spawnSync('./node_modules/.bin/wrangler', ['secret', 'put', 'BOOTSTRAP_CODE', '-c', configuration], {
  input: code, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
});
if (result.status !== 0) {
  console.error('Could not install the bootstrap secret. The local code was retained for retry.');
  process.exit(result.status ?? 1);
}
console.log(`Owner setup code stored in ${destination} and installed as a Worker secret.`);
