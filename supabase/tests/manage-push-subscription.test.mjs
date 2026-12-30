import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'

const functionSource = readFileSync(
  new URL('../functions/manage-push-subscription/index.ts', import.meta.url),
  'utf8',
)
const config = readFileSync(
  new URL('../config.toml', import.meta.url),
  'utf8',
)
const migration = readFileSync(
  new URL('../migrations/20261229141500_hourly_push_reminder_foundation.sql', import.meta.url),
  'utf8',
)
const statusMigration = readFileSync(
  new URL('../migrations/20261229143000_has_enabled_push_subscription.sql', import.meta.url),
  'utf8',
)
const functionUrl = new URL(
  '../functions/manage-push-subscription/index.ts',
  import.meta.url,
).href

test('function uses verified bearer auth and rejects unauthenticated or inactive callers', () => {
  assert.match(functionSource, /auth\.getUser\(\s*bearerMatch\[1\]/)
  assert.match(functionSource, /\.from\("profiles"\)[\s\S]*?\.select\("is_active"\)[\s\S]*?\.eq\("id", profileId\)/)
  assert.match(functionSource, /profile\.is_active !== true/)
  assert.match(functionSource, /Authentication required.*401/s)
  assert.match(functionSource, /Invalid or expired login session.*401/s)
  assert.doesNotMatch(functionSource, /payload\.profile_id|body\.profile_id/)
})

test('register payload is strictly shaped and subscription fields are validated', () => {
  assert.match(functionSource, /action !== "register" && action !== "disable"/)
  assert.match(functionSource, /allowedKeys/)
  assert.match(functionSource, /endpoint\.trim\(\)/)
  assert.match(functionSource, /p256dhKey\.length > 512/)
  assert.match(functionSource, /authKey\.length > 512/)
  assert.match(functionSource, /url\.protocol === "https:"/)
  assert.match(functionSource, /url\.username === ""/)
  assert.match(functionSource, /url\.password === ""/)
})

test('RPC calls use exact names and arguments derived from verified profileId', () => {
  assert.match(
    functionSource,
    /"replace_push_subscription"[\s\S]*?p_profile_id: profileId[\s\S]*?p_endpoint: endpoint[\s\S]*?p_p256dh_key: p256dhKey[\s\S]*?p_auth_key: authKey/,
  )
  assert.match(
    functionSource,
    /"disable_push_subscription"[\s\S]*?p_profile_id: profileId/,
  )
  assert.doesNotMatch(functionSource, /\.from\("push_subscriptions"\)/)
})

test('function-specific config requires JWT verification and migration RPCs retain exact signatures', () => {
  assert.match(
    config,
    /\[functions\.manage-push-subscription\][\s\S]*?enabled = true[\s\S]*?verify_jwt = true[\s\S]*?entrypoint/,
  )
  assert.match(
    migration,
    /create or replace function public\.replace_push_subscription\(\s*p_profile_id uuid,\s*p_endpoint text,\s*p_p256dh_key text,\s*p_auth_key text\s*\)/i,
  )
  assert.match(
    migration,
    /create or replace function public\.disable_push_subscription\(\s*p_profile_id uuid\s*\)/i,
  )
  assert.match(functionSource, /PUSH_CORS_ALLOWED_ORIGINS/)
  assert.doesNotMatch(functionSource, /Access-Control-Allow-Origin["']?\s*[:=]\s*["']\*/)
  assert.match(functionSource, /"Vary": "Origin"/)
  assert.match(functionSource, /allowedOrigins\.has\(origin\)/)
  assert.match(functionSource, /headers\["Access-Control-Allow-Origin"\] = origin/)
  assert.match(functionSource, /req\.method === "OPTIONS"[\s\S]*?corsHeaders\(origin\)/)
})

test('origin allowlist parser permits HTTPS and local-development HTTP origins only', () => {
  assert.match(functionSource, /url\.protocol === "https:"/)
  assert.match(functionSource, /url\.protocol !== "http:"/)
  assert.match(functionSource, /normalizedHostname === "localhost"/)
  assert.match(functionSource, /ipv4Parts\[0\] === "127"/)
  assert.match(functionSource, /Number\(part\) <= 255/)
  assert.match(functionSource, /normalizedHostname === "::1"/)
})

test('origin validation rejects wildcard, paths, credentials and insecure HTTP origins', () => {
  assert.match(functionSource, /origin === "\*"/)
  assert.match(functionSource, /url\.pathname !== "\/"/)
  assert.match(functionSource, /url\.search !== ""/)
  assert.match(functionSource, /url\.hash !== ""/)
  assert.match(functionSource, /url\.username !== ""/)
  assert.match(functionSource, /url\.password !== ""/)
  assert.match(functionSource, /CORS is a browser policy, not server-side authentication/)
  assert.match(functionSource, /Requests without Origin are allowed through normal Bearer authentication/)
  assert.match(
    functionSource,
    /if \(req\.method === "OPTIONS"\) \{\s*return new Response\("Forbidden origin"/,
  )
  assert.match(
    functionSource,
    /return new Response\("Forbidden origin",\s*\{\s*status: 403,\s*headers: corsHeadersBase,\s*\}\)/,
  )
})

function runDenoEval(code, env = {}) {
  return execFileSync(
    'deno',
    ['eval', '--allow-env', '--node-modules-dir=auto', code],
    {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      timeout: 120_000,
    },
  ).trim()
}

test('parseAllowedOrigins executable validation cases', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const cases = [
      ['https://example.com', ['https://example.com']],
      ['https://example.com:8443', ['https://example.com:8443']],
      ['http://localhost:3000', ['http://localhost:3000']],
      ['http://127.0.0.1:3000', ['http://127.0.0.1:3000']],
      ['http://127.42.0.9:5173', ['http://127.42.0.9:5173']],
      ['http://[::1]:3000', ['http://[::1]:3000']],
      ['http://example.com', []],
      ['*', []],
      ['https://user:pass@example.com', []],
      ['https://example.com/path', []],
      ['https://example.com?x=1', []],
      ['https://example.com#fragment', []],
      ['not an origin', []],
    ];
    for (const [raw, expected] of cases) {
      const actual = [...module.parseAllowedOrigins(raw)];
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(raw + ': ' + JSON.stringify(actual));
      }
    }
  `)
  assert.equal(output, '')
})

test('origin-less requests require Bearer authentication', async () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const response = await module.handlePushSubscriptionRequest(
      new Request('https://edge.example/functions/manage-push-subscription', { method: 'POST' }),
    );
    if (response.status !== 401) throw new Error('expected 401');
  `)
  assert.equal(output, '')
})

test('rejected OPTIONS response has no Access-Control-Allow-Origin', async () => {
  const output = runDenoEval(`
    Deno.env.set('PUSH_CORS_ALLOWED_ORIGINS', 'https://allowed.example');
    const module = await import(${JSON.stringify(functionUrl)});
    const response = await module.handlePushSubscriptionRequest(
      new Request('https://edge.example/functions/manage-push-subscription', {
        method: 'OPTIONS',
        headers: { Origin: 'https://unknown.example' },
      }),
    );
    if (response.status !== 403) throw new Error('expected 403');
    if (response.headers.has('Access-Control-Allow-Origin')) throw new Error('unexpected allow-origin');
  `)
  assert.equal(output, '')
})

test('status action uses the service-role enabled-subscription RPC and returns only enabled', () => {
  assert.match(functionSource, /action !== "register" && action !== "disable" && action !== "status"/)
  assert.match(functionSource, /if \(action === "status"\)/)
  assert.match(functionSource, /"has_enabled_push_subscription"/)
  assert.match(functionSource, /p_profile_id: profileId/)
  assert.match(functionSource, /return json\(\{ enabled \}, 200, origin\)/)
  const statusStart = functionSource.indexOf('if (action === "status")')
  const statusEnd = functionSource.indexOf('if (action === "disable")', statusStart)
  assert.notEqual(statusStart, -1)
  assert.notEqual(statusEnd, -1)
  const statusSection = functionSource.slice(statusStart, statusEnd)
  assert.doesNotMatch(statusSection, /endpoint|p256dh_key|auth_key/)
})

test('has_enabled_push_subscription migration has boolean security-definer contract', () => {
  assert.match(
    statusMigration,
    /create or replace function public\.has_enabled_push_subscription\(\s*p_profile_id uuid\s*\)\s*returns boolean/i,
  )
  assert.match(statusMigration, /security definer\s+set search_path = ''\s+set row_security = off/i)
  assert.match(statusMigration, /alter function public\.has_enabled_push_subscription\(uuid\) owner to postgres/i)
  assert.match(
    statusMigration,
    /revoke all on function public\.has_enabled_push_subscription\(uuid\)\s+from public, anon, authenticated/i,
  )
  assert.match(
    statusMigration,
    /grant execute on function public\.has_enabled_push_subscription\(uuid\)\s+to service_role/i,
  )
})

test('frontend rechecks cancellation after server status request', () => {
  const controlSource = readFileSync(
    new URL('../../web/src/components/PushReminderControl.tsx', import.meta.url),
    'utf8',
  )
  assert.match(
    controlSource,
    /"manage-push-subscription"[\s\S]*?body: \{ action: "status" \}[\s\S]*?\}\);[\s\S]*?if \(cancelled\) return;/,
  )
})
