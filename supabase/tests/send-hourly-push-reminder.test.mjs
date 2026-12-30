import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const functionUrl = new URL(
  '../functions/send-hourly-push-reminder/index.ts',
  import.meta.url,
).href
const functionSource = readFileSync(
  new URL('../functions/send-hourly-push-reminder/index.ts', import.meta.url),
  'utf8',
)
const migrationSource = readFileSync(
  new URL('../migrations/20261229143500_disable_push_subscription_if_endpoint_matches.sql', import.meta.url),
  'utf8',
)
const replacementMigrationSource = readFileSync(
  new URL('../migrations/20261229141500_hourly_push_reminder_foundation.sql', import.meta.url),
  'utf8',
)

function runDenoEval(code) {
  return execFileSync(
    'deno',
    ['eval', '--allow-env', '--allow-net', '--node-modules-dir=auto', code],
    {
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, HOURLY_PUSH_TEST_MODE: '1' },
    },
  ).trim()
}

test('sender derives fresh aligned Asia/Kolkata-compatible UTC hour timestamps', () => {
  assert.match(functionSource, /deriveScheduledHour/)
  assert.match(functionSource, /utc\.setUTCMinutes\(30\)/)
  assert.match(functionSource, /now\.getUTCMinutes\(\) !== 30/)
  assert.match(functionSource, /is_hourly_reminder_fresh/)
})

test('sender checks freshness before claim and rejects duplicate claim conflicts', () => {
  assert.match(functionSource, /"is_hourly_reminder_fresh"/)
  assert.match(functionSource, /"claim_hourly_reminder_delivery"/)
  assert.match(functionSource, /claimed !== true/)
  assert.match(functionSource, /counts\.skipped\+\+/)
  assert.match(functionSource, /claimError/)
})

test('successful send marks sent and provider failures mark failed', () => {
  assert.match(functionSource, /"mark_hourly_reminder_sent"/)
  assert.match(functionSource, /markedSent !== true/)
  assert.match(functionSource, /"mark_hourly_reminder_failed"/)
  assert.match(functionSource, /Please check your Mark Busy or Free status\./)
  assert.match(functionSource, /provider_410/)
  assert.match(functionSource, /provider_404/)
  assert.match(functionSource, /provider_429/)
  assert.match(functionSource, /provider_5xx/)
})

test('endpoint security rejects private and rebinding addresses', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    if (module.isPublicIp('127.0.0.1') !== false) throw new Error('loopback accepted');
    if (module.isPublicIp('10.0.0.1') !== false) throw new Error('private IPv4 accepted');
    if (module.isPublicIp('169.254.169.254') !== false) throw new Error('link-local accepted');
    if (module.isPublicIp('::1') !== false) throw new Error('IPv6 loopback accepted');
    if (module.isPublicIp('fd00::1') !== false) throw new Error('IPv6 ULA accepted');
    if (module.isPublicIp('::ffff:127.0.0.1') !== false) throw new Error('mapped loopback accepted');
    if (module.isPublicIp('::ffff:10.0.0.1') !== false) throw new Error('mapped private IPv4 accepted');
    if (module.isPublicIp('fe80::1') !== false) throw new Error('IPv6 link-local accepted');
    if (module.isPublicIp('ff02::1') !== false) throw new Error('IPv6 multicast accepted');
    if (module.isPublicIp('2001:db8::1') !== false) throw new Error('IPv6 documentation accepted');
    if (module.isPublicIp('2002:4860:4860::8888') !== false) throw new Error('6to4 address accepted');
    if (module.isPublicIp('3fff::1') !== false) throw new Error('reserved IPv6 accepted');
    if (module.isPublicIp('2606:4700:4700::1111') !== true) throw new Error('public IPv6 rejected');
    if (module.isPublicIp('8.8.8.8') !== true) throw new Error('public IPv4 rejected');

    const resolveDns = async () => ['8.8.8.8'];
    const defaultPort = await module.validatePushEndpoint('https://push.example.test/x', resolveDns);
    if (defaultPort.safe !== true) throw new Error('default HTTPS port rejected');
    const explicit443 = await module.validatePushEndpoint('https://push.example.test:443/x', resolveDns);
    if (explicit443.safe !== true) throw new Error('port 443 rejected');
    const otherPort = await module.validatePushEndpoint('https://push.example.test:8443/x', resolveDns);
    if (otherPort.safe !== false) throw new Error('non-443 HTTPS port accepted');
  `)
  assert.equal(output, '')
})

test('DNS answers reject mixed and all-private answers and preserve address families', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});

    const mixed = await module.validatePushEndpoint(
      'https://mixed.example.test/x',
      async (_hostname, type) => type === 'A' ? ['8.8.8.8'] : ['fd00::1'],
    );
    if (mixed.safe !== false) throw new Error('mixed public/private DNS accepted');

    const allPrivate = await module.validatePushEndpoint(
      'https://private.example.test/x',
      async (_hostname, type) => type === 'A' ? ['10.0.0.1'] : ['fd00::1'],
    );
    if (allPrivate.safe !== false) throw new Error('all-private DNS accepted');

    const ipv4Only = await module.validatePushEndpoint(
      'https://ipv4.example.test/x',
      async (_hostname, type) => type === 'A' ? ['8.8.8.8'] : [],
    );
    if (ipv4Only.safe !== true || ipv4Only.addresses.join(',') !== '8.8.8.8') {
      throw new Error('IPv4-only DNS rejected');
    }

    const ipv6Only = await module.validatePushEndpoint(
      'https://ipv6.example.test/x',
      async (_hostname, type) => type === 'AAAA' ? ['2606:4700:4700::1111'] : [],
    );
    if (ipv6Only.safe !== true || ipv6Only.addresses.join(',') !== '2606:4700:4700::1111') {
      throw new Error('IPv6-only DNS rejected');
    }

    const noAnswers = await module.validatePushEndpoint(
      'https://missing.example.test/x',
      async () => [],
    );
    if (noAnswers.safe !== false) throw new Error('hostname with no answers accepted');
  `)
  assert.equal(output, '')
})

test('pinned HTTPS agent supports normal and all lookup callback forms', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const agent = module.createPinnedHttpsAgent(['2606:4700:4700::1111']);
    const lookup = agent.options.lookup;
    if (typeof lookup !== 'function') throw new Error('pinned lookup missing');

    let normal;
    lookup('push.example.test', 0, (error, address, family) => {
      normal = { error, address, family };
    });
    if (normal.error !== null || normal.address !== '2606:4700:4700::1111' || normal.family !== 6) {
      throw new Error('normal lookup callback incompatible');
    }

    let all;
    lookup('push.example.test', { all: true }, (error, addresses) => {
      all = { error, addresses };
    });
    if (
      all.error !== null
      || all.addresses.length !== 1
      || all.addresses[0].address !== '2606:4700:4700::1111'
      || all.addresses[0].family !== 6
    ) {
      throw new Error('all lookup callback incompatible');
    }
  `)
  assert.equal(output, '')
})

test('DNS rebinding changes are rejected before delivery', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    let call = 0;
    const resolveDns = async (_hostname, type) => {
      call++;
      if (call === 1) return type === 'A' ? ['8.8.8.8'] : [];
      if (call === 2) return type === 'A' ? ['1.1.1.1'] : [];
      if (call === 3) return type === 'A' ? ['1.1.1.1'] : [];
      return [];
    };
    const first = await module.validatePushEndpoint('https://rebind.example.test/x', resolveDns);
    const preSend = await module.validatePushEndpoint('https://rebind.example.test/x', resolveDns);
    if (!first.safe || !preSend.safe) throw new Error('public DNS answers rejected');
    if (first.addresses.join(',') === preSend.addresses.join(',')) {
      throw new Error('rebinding address change was not detected');
    }
  `)
  assert.equal(output, '')
})

test('processHourlyPush stops before notification when DNS changes before send', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const scheduledHour = '2026-12-29T11:30:00.000Z';
    let aResolutionCount = 0;
    let senderCalls = 0;
    let failedCode = null;
    let sentCalls = 0;

    const supabase = {
      rpc: async (name, args) => {
        if (name === 'list_enabled_push_subscriptions') {
          return {
            data: [{
              profile_id: 'p-rebind-before',
              endpoint: 'https://push.example.test/x',
              p256dh_key: 'k',
              auth_key: 'a',
            }],
            error: null,
          };
        }
        if (name === 'is_hourly_reminder_fresh') return { data: true, error: null };
        if (name === 'claim_hourly_reminder_delivery') return { data: true, error: null };
        if (name === 'mark_hourly_reminder_failed') {
          failedCode = args.p_failure_code;
          return { data: true, error: null };
        }
        if (name === 'mark_hourly_reminder_sent') {
          sentCalls++;
          return { data: true, error: null };
        }
        if (name === 'disable_push_subscription_if_endpoint_matches') {
          return { data: false, error: null };
        }
        throw new Error('unexpected RPC ' + name);
      },
    };

    const result = await module.processHourlyPush(supabase, scheduledHour, {
      resolveDns: async (_hostname, type) => {
        if (type === 'A') {
          aResolutionCount++;
          return [aResolutionCount === 1 ? '8.8.8.8' : '1.1.1.1'];
        }
        return [];
      },
      sendNotification: async () => {
        senderCalls++;
      },
    });

    if (senderCalls !== 0) throw new Error('notification was sent after DNS rebinding');
    if (sentCalls !== 0) throw new Error('delivery was marked sent after DNS rebinding');
    if (failedCode !== 'endpoint_rebinding') throw new Error('failure was not endpoint_rebinding');
    if (result.failed !== 1) throw new Error('failed count was not recorded');
  `)
  assert.equal(output, '')
})

test('processHourlyPush rejects DNS changes after notification sending', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const scheduledHour = '2026-12-29T11:30:00.000Z';
    let aResolutionCount = 0;
    let senderCalls = 0;
    let failedCode = null;
    let sentCalls = 0;

    const supabase = {
      rpc: async (name, args) => {
        if (name === 'list_enabled_push_subscriptions') {
          return {
            data: [{
              profile_id: 'p-rebind-after',
              endpoint: 'https://push.example.test/x',
              p256dh_key: 'k',
              auth_key: 'a',
            }],
            error: null,
          };
        }
        if (name === 'is_hourly_reminder_fresh') return { data: true, error: null };
        if (name === 'claim_hourly_reminder_delivery') return { data: true, error: null };
        if (name === 'mark_hourly_reminder_failed') {
          failedCode = args.p_failure_code;
          return { data: true, error: null };
        }
        if (name === 'mark_hourly_reminder_sent') {
          sentCalls++;
          return { data: true, error: null };
        }
        if (name === 'disable_push_subscription_if_endpoint_matches') {
          return { data: false, error: null };
        }
        throw new Error('unexpected RPC ' + name);
      },
    };

    const result = await module.processHourlyPush(supabase, scheduledHour, {
      resolveDns: async (_hostname, type) => {
        if (type === 'A') {
          aResolutionCount++;
          if (aResolutionCount <= 2) return ['8.8.8.8'];
          return ['1.1.1.1'];
        }
        return [];
      },
      sendNotification: async () => {
        senderCalls++;
      },
    });

    if (senderCalls !== 1) throw new Error('notification should be sent before post-send DNS check');
    if (sentCalls !== 0) throw new Error('delivery was marked sent after DNS rebinding');
    if (failedCode !== 'endpoint_rebinding') throw new Error('post-send failure was not endpoint_rebinding');
    if (result.failed !== 1) throw new Error('post-send failed count was not recorded');
  `)
  assert.equal(output, '')
})

test('pinned HTTPS agent is passed to Web Push and callback support is executable', () => {
  assert.match(
    functionSource,
    /agent:\s*createPinnedHttpsAgent\(preSendCheck\.addresses\)/,
  )
  assert.match(functionSource, /await webPush\.sendNotification/)

  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const agent = module.createPinnedHttpsAgent(['2606:4700:4700::1111']);
    if (!(agent && typeof agent === 'object')) throw new Error('pinned agent was not created');
  `)
  assert.equal(output, '')
})

test('Web Push uses TTL zero and only disables a matching old endpoint', () => {
  assert.match(functionSource, /TTL: 0/)
  assert.doesNotMatch(functionSource, /TTL: 3600/)
  assert.match(functionSource, /url\.port !== ""/)
  assert.match(functionSource, /disable_push_subscription_if_endpoint_matches/)
  assert.match(functionSource, /p_profile_id: subscription\.profile_id/)
  assert.match(functionSource, /p_endpoint: subscription\.endpoint/)
})

test('atomic endpoint-match migration is security-definer and service-role-only', () => {
  assert.match(
    migrationSource,
    /create or replace function public\.disable_push_subscription_if_endpoint_matches\(\s*p_profile_id uuid,\s*p_endpoint text\s*\)/i,
  )
  assert.match(migrationSource, /returns boolean/i)
  assert.match(migrationSource, /security definer\s+set search_path = ''\s+set row_security = off/i)
  assert.match(
    migrationSource,
    /alter function public\.disable_push_subscription_if_endpoint_matches\(\s*uuid,\s*text\s*\) owner to postgres/i,
  )
  assert.match(
    migrationSource,
    /revoke all on function public\.disable_push_subscription_if_endpoint_matches\([\s\S]*?from public, anon, authenticated/i,
  )
  assert.match(
    migrationSource,
    /grant execute on function public\.disable_push_subscription_if_endpoint_matches\([\s\S]*?to service_role/i,
  )
  assert.match(
    migrationSource,
    /where s\.profile_id = p_profile_id\s+and s\.endpoint = p_endpoint\s+and s\.enabled/i,
  )
})

test('replacement and endpoint-disable RPCs use the exact same advisory lock', () => {
  const replacementStart = replacementMigrationSource.indexOf(
    'create or replace function public.replace_push_subscription',
  )
  const replacementEnd = replacementMigrationSource.indexOf(
    'create or replace function public.list_enabled_push_subscriptions',
    replacementStart,
  )
  const replacementSection = replacementMigrationSource.slice(
    replacementStart,
    replacementEnd,
  )

  assert.match(
    replacementSection,
    /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtextextended\('zygal-push-subscription-replacement', 0\)\s*\)/,
  )
  assert.match(
    migrationSource,
    /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtextextended\('zygal-push-subscription-replacement', 0\)\s*\)/,
  )
})

test('mark-failed and endpoint-disable RPC exceptions are isolated', () => {
  assert.match(
    functionSource,
    /try \{\s*const \{ error: markFailedError \} = await supabase\.rpc\(\s*"mark_hourly_reminder_failed"/,
  )
  assert.match(
    functionSource,
    /\} catch \{\s*console\.error\("Could not record failed hourly push reminder"\);\s*\}/,
  )
  assert.match(
    functionSource,
    /if \(failureCode === "provider_404" \|\| failureCode === "provider_410"\) \{\s*try \{/,
  )
  assert.match(
    functionSource,
    /\} catch \{\s*console\.error\("Could not disable expired push subscription"\);\s*\}/,
  )
})

test('404 or 410 replacement race does not disable the new subscription', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const scheduledHour = '2026-12-29T11:30:00.000Z';
    let atomicCalls = 0;
    let disableProfile = null;
    let disableEndpoint = null;
    let disabled = false;
    const supabase = {
      rpc: async (name, args) => {
        if (name === 'list_enabled_push_subscriptions') {
          return { data: [{ profile_id: 'p1', endpoint: 'https://old.example.test/x', p256dh_key: 'k', auth_key: 'a' }], error: null };
        }
        if (name === 'is_hourly_reminder_fresh') return { data: true, error: null };
        if (name === 'claim_hourly_reminder_delivery') return { data: true, error: null };
        if (name === 'mark_hourly_reminder_failed') return { data: true, error: null };
        if (name === 'disable_push_subscription_if_endpoint_matches') {
          atomicCalls++;
          disableProfile = args.p_profile_id;
          disableEndpoint = args.p_endpoint;
          const currentEndpoint = 'https://new.example.test/x';
          disabled = args.p_endpoint === currentEndpoint;
          return { data: disabled, error: null };
        }
        throw new Error('unexpected RPC ' + name);
      },
    };
    await module.processHourlyPush(supabase, scheduledHour, {
      resolveDns: async () => ['8.8.8.8'],
      sendNotification: async () => {
        const error = new Error('gone');
        error.statusCode = 410;
        throw error;
      },
    });
    if (atomicCalls !== 1) throw new Error('atomic endpoint RPC was not called');
    if (disableProfile !== 'p1') throw new Error('profile ID was not passed');
    if (disableEndpoint !== 'https://old.example.test/x') throw new Error('old endpoint was not passed');
    if (disabled !== false) throw new Error('replacement endpoint was disabled');
  `)
  assert.equal(output, '')
})

test('individual employee processing is isolated', () => {
  assert.match(functionSource, /for \(const row of subscriptions as unknown\[\]\)/)
  assert.match(functionSource, /catch \(error\)/)
  assert.match(functionSource, /counts\.failed\+\+/)
  assert.doesNotMatch(functionSource, /return json\(\{ counts \}, 500/)
})

test('process sequence handles freshness, conflicts, success and provider failure', () => {
  const output = runDenoEval(`
    const module = await import(${JSON.stringify(functionUrl)});
    const scheduledHour = '2026-12-29T11:30:00.000Z';

    function fakeSupabase(rpcImpl) {
      return { rpc: async (name, args) => rpcImpl(name, args) };
    }

    const conflict = fakeSupabase(async (name) => {
      if (name === 'list_enabled_push_subscriptions') {
        return { data: [{ profile_id: 'p1', endpoint: 'https://push.example.test/x', p256dh_key: 'k', auth_key: 'a' }], error: null };
      }
      if (name === 'is_hourly_reminder_fresh') return { data: true, error: null };
      if (name === 'claim_hourly_reminder_delivery') return { data: false, error: null };
      throw new Error('unexpected RPC ' + name);
    });
    const conflictResult = await module.processHourlyPush(conflict, scheduledHour, { resolveDns: async () => ['8.8.8.8'] });
    if (conflictResult.claimed !== 0 || conflictResult.sent !== 0) throw new Error('claim conflict not isolated');

    const success = fakeSupabase(async (name) => {
      if (name === 'list_enabled_push_subscriptions') {
        return { data: [{ profile_id: 'p2', endpoint: 'https://push.example.test/x', p256dh_key: 'k', auth_key: 'a' }], error: null };
      }
      if (name === 'is_hourly_reminder_fresh') return { data: true, error: null };
      if (name === 'claim_hourly_reminder_delivery') return { data: true, error: null };
      if (name === 'mark_hourly_reminder_sent') return { data: true, error: null };
      throw new Error('unexpected RPC ' + name);
    });
    const sentResult = await module.processHourlyPush(success, scheduledHour, {
      resolveDns: async () => ['8.8.8.8'],
      sendNotification: async () => {},
    });
    if (sentResult.sent !== 1 || sentResult.claimed !== 1) throw new Error('successful send not recorded');

    let failedCode = null;
    const providerFailure = fakeSupabase(async (name, args) => {
      if (name === 'list_enabled_push_subscriptions') {
        return { data: [{ profile_id: 'p3', endpoint: 'https://push.example.test/x', p256dh_key: 'k', auth_key: 'a' }], error: null };
      }
      if (name === 'is_hourly_reminder_fresh') return { data: true, error: null };
      if (name === 'claim_hourly_reminder_delivery') return { data: true, error: null };
      if (name === 'mark_hourly_reminder_failed') {
        failedCode = args.p_failure_code;
        return { data: true, error: null };
      }
      if (name === 'disable_push_subscription_if_endpoint_matches') return { data: true, error: null };
      throw new Error('unexpected RPC ' + name);
    });
    await module.processHourlyPush(providerFailure, scheduledHour, {
      resolveDns: async () => ['8.8.8.8'],
      sendNotification: async () => {
        const error = new Error('gone');
        error.statusCode = 410;
        throw error;
      },
    });
    if (failedCode !== 'provider_410') throw new Error('provider failure not marked');
  `)
  assert.equal(output, '')
})
