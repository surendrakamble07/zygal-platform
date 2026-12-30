import {
  createClient,
  type SupabaseClient,
} from "jsr:@supabase/supabase-js@2";
import { Agent as HttpsAgent } from "node:https";
import webPush from "npm:web-push@3.6.7";

export const REMINDER_TEXT = "Please check your Mark Busy or Free status.";

const JSON_HEADERS = {
  "Content-Type": "application/json",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: JSON_HEADERS,
  });
}

async function parseEmptyJsonObject(req: Request): Promise<boolean> {
  const text = await req.text();
  if (!text.trim()) return true;
  const value = JSON.parse(text);
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.keys(value).length === 0;
}

function constantTimeEqual(left: string, right: string): boolean {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function deriveScheduledHour(now: Date): string {
  if (!Number.isFinite(now.getTime())) {
    throw new Error("Invalid scheduler time");
  }

  const utc = new Date(now);
  utc.setUTCSeconds(0, 0);
  utc.setUTCMinutes(30);
  return utc.toISOString();
}

export function isSafeIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (
    parts.length !== 4
    || parts.some((part) =>
      !Number.isInteger(part) || part < 0 || part > 255
    )
  ) return false;

  const [a, b, c] = parts;
  if (a === 0) return false;
  if (a === 10) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && b === 18) return false;
  if (a === 198 && b === 19) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

function parseIpv6(address: string): number[] | null {
  const text = address.toLowerCase().split("%")[0];
  if (!text || text.includes(":::")) return null;

  let head = text;
  let tail: number[] | null = null;
  const lastColon = text.lastIndexOf(":");
  if (lastColon >= 0) {
    const tailText = text.slice(lastColon + 1);
    if (tailText.includes(".")) {
      const ipv4 = tailText.split(".").map(Number);
      if (
        ipv4.length !== 4
        || ipv4.some((part) =>
          !Number.isInteger(part) || part < 0 || part > 255
        )
      ) return null;
      tail = [
        (ipv4[0] << 8) | ipv4[1],
        (ipv4[2] << 8) | ipv4[3],
      ];
      head = text.slice(0, lastColon);
    }
  }

  if (!head.includes(":")) return null;
  if (head === ":") head = "::";

  const halves = head.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] => {
    if (!side) return [];
    return side.split(":").map((part) => {
      if (!part || !/^[0-9a-f]{1,4}$/.test(part)) return -1;
      return Number.parseInt(part, 16);
    });
  };

  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (
    [...left, ...right].some((part) => part < 0)
    || (tail && tail.some((part) => part < 0))
  ) return null;

  const explicit = [...left, ...right, ...(tail ?? [])];
  if (halves.length === 1) {
    if (explicit.length !== 8) return null;
  } else {
    const missing = 8 - explicit.length;
    if (missing < 1) return null;
    return [
      ...left,
      ...Array(missing).fill(0),
      ...right,
      ...(tail ?? []),
    ];
  }
  return explicit;
}

function isInIpv6Prefix(
  words: number[],
  prefixWords: number[],
  prefixBits: number,
): boolean {
  const fullWords = Math.floor(prefixBits / 16);
  for (let i = 0; i < fullWords; i++) {
    if (words[i] !== prefixWords[i]) return false;
  }
  const remaining = prefixBits % 16;
  if (remaining === 0) return true;
  const mask = (0xffff << (16 - remaining)) & 0xffff;
  return (words[fullWords] & mask) === (prefixWords[fullWords] & mask);
}

export function isSafeIpv6(address: string): boolean {
  const words = parseIpv6(address);
  if (!words) return false;

  const mapped = words[0] === 0 && words[1] === 0
    && words[2] === 0 && words[3] === 0
    && words[4] === 0
    && words[5] === 0xffff;
  if (mapped) {
    const embedded = [
      words[6] >> 8,
      words[6] & 0xff,
      words[7] >> 8,
      words[7] & 0xff,
    ].join(".");
    return isSafeIpv4(embedded);
  }

  if (isInIpv6Prefix(words, [0, 0, 0, 0, 0, 0, 0, 0], 128)) return false;
  if (isInIpv6Prefix(words, [0, 0, 0, 0, 0, 0, 0, 1], 128)) return false;
  if (isInIpv6Prefix(words, [0xfc00, 0, 0, 0, 0, 0, 0, 0], 7)) return false;
  if (isInIpv6Prefix(words, [0xfe80, 0, 0, 0, 0, 0, 0, 0], 10)) return false;
  if (isInIpv6Prefix(words, [0xff00, 0, 0, 0, 0, 0, 0, 0], 8)) return false;
  if (isInIpv6Prefix(words, [0x2001, 0x0db8, 0, 0, 0, 0, 0, 0], 32)) return false;
  if (isInIpv6Prefix(words, [0x2001, 0x0002, 0, 0, 0, 0, 0, 0], 48)) return false;
  if (isInIpv6Prefix(words, [0x2001, 0x0010, 0, 0, 0, 0, 0, 0], 28)) return false;
  if (isInIpv6Prefix(words, [0x2001, 0x0020, 0, 0, 0, 0, 0, 0], 28)) return false;
  if (isInIpv6Prefix(words, [0x2001, 0x0000, 0, 0, 0, 0, 0, 0], 32)) return false;
  if (isInIpv6Prefix(words, [0x64, 0xff9b, 0, 0, 0, 0, 0, 0], 96)) return false;
  if (isInIpv6Prefix(words, [0x64, 0xff9b, 1, 0, 0, 0, 0, 0], 48)) return false;
  if (isInIpv6Prefix(words, [0x100, 0, 0, 0, 0, 0, 0, 0], 64)) return false;
  if (isInIpv6Prefix(words, [0x3fff, 0, 0, 0, 0, 0, 0, 0], 20)) return false;
  if (isInIpv6Prefix(words, [0x5f00, 0, 0, 0, 0, 0, 0, 0], 16)) return false;

  if (isInIpv6Prefix(words, [0x2002, 0, 0, 0, 0, 0, 0, 0], 16)) return false;

  const globalUnicast = (words[0] & 0xe000) === 0x2000;
  return globalUnicast;
}

export function isPublicIp(address: string): boolean {
  if (address.includes(":")) return isSafeIpv6(address);
  return isSafeIpv4(address);
}

export function createPinnedHttpsAgent(addresses: string[]): HttpsAgent {
  const address = addresses[0];
  const family = address.includes(":") ? 6 : 4;
  return new HttpsAgent({
    lookup: (
      _hostname: string,
      options: number | { all?: boolean },
      callback:
        | ((error: NodeJS.ErrnoException | null, resolvedAddress: string, resolvedFamily: number) => void)
        | ((error: NodeJS.ErrnoException | null, resolvedAddresses: Array<{ address: string; family: number }>) => void),
    ) => {
      if (typeof options === "object" && options.all === true) {
        (callback as (
          error: NodeJS.ErrnoException | null,
          resolvedAddresses: Array<{ address: string; family: number }>,
        ) => void)(null, [{ address, family }]);
        return;
      }
      (callback as (
        error: NodeJS.ErrnoException | null,
        resolvedAddress: string,
        resolvedFamily: number,
      ) => void)(null, address, family);
    },
  });
}

interface EndpointSecurityResult {
  safe: boolean;
  addresses: string[];
}

export async function validatePushEndpoint(
  endpoint: unknown,
  resolveDns: (
    hostname: string,
    recordType: "A" | "AAAA",
  ) => Promise<string[]> = Deno.resolveDns,
): Promise<EndpointSecurityResult> {
  if (typeof endpoint !== "string" || endpoint.length > 2048) {
    return { safe: false, addresses: [] };
  }

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { safe: false, addresses: [] };
  }

  if (
    url.protocol !== "https:"
    || url.port !== ""
    || url.username
    || url.password
    || url.hash
    || url.hostname.length === 0
  ) {
    return { safe: false, addresses: [] };
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const ipv4Literal = /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);
  const ipv6Literal = hostname.includes(":");
  if (ipv4Literal || ipv6Literal) {
    return isPublicIp(hostname)
      ? { safe: true, addresses: [hostname] }
      : { safe: false, addresses: [] };
  }

  const [aResult, aaaaResult] = await Promise.allSettled([
    resolveDns(hostname, "A"),
    resolveDns(hostname, "AAAA"),
  ]);
  const a = aResult.status === "fulfilled" ? aResult.value : [];
  const aaaa = aaaaResult.status === "fulfilled" ? aaaaResult.value : [];
  const resolved = [...a, ...aaaa];

  if (resolved.length === 0) {
    return { safe: false, addresses: [] };
  }
  if (resolved.some((address) => !isPublicIp(address))) {
    return { safe: false, addresses: [] };
  }

  return {
    safe: true,
    addresses: [...new Set(resolved)],
  };
}

export interface SubscriptionRow {
  profile_id: string;
  endpoint: string;
  p256dh_key: string;
  auth_key: string;
}

export interface HourlyPushCounts {
  scheduled_hour: string;
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface HourlyPushDependencies {
  resolveDns?: (
    hostname: string,
    recordType: "A" | "AAAA",
  ) => Promise<string[]>;
  sendNotification?: (
    subscription: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    },
  ) => Promise<void>;
}

export async function processHourlyPush(
  supabase: SupabaseClient,
  scheduledHour: string,
  dependencies: HourlyPushDependencies = {},
): Promise<HourlyPushCounts> {
  const counts: HourlyPushCounts = {
    scheduled_hour: scheduledHour,
    claimed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
  };

  const { data: subscriptions, error: listError } = await supabase.rpc(
    "list_enabled_push_subscriptions",
  );
  if (listError) throw new Error("Could not load push subscriptions");
  if (!Array.isArray(subscriptions)) throw new Error("Invalid subscription list");

  for (const row of subscriptions as unknown[]) {
    if (!row || typeof row !== "object") {
      counts.skipped++;
      continue;
    }
    const subscription = row as Partial<SubscriptionRow>;
    if (
      typeof subscription.profile_id !== "string"
      || typeof subscription.endpoint !== "string"
      || typeof subscription.p256dh_key !== "string"
      || typeof subscription.auth_key !== "string"
    ) {
      counts.skipped++;
      continue;
    }

    const { data: fresh, error: freshError } = await supabase.rpc(
      "is_hourly_reminder_fresh",
      { p_scheduled_hour: scheduledHour },
    );
    if (freshError || fresh !== true) {
      counts.skipped++;
      continue;
    }

    const { data: claimed, error: claimError } = await supabase.rpc(
      "claim_hourly_reminder_delivery",
      {
        p_profile_id: subscription.profile_id,
        p_scheduled_hour: scheduledHour,
      },
    );
    if (claimError || claimed !== true) {
      counts.skipped++;
      continue;
    }
    counts.claimed++;

    let failureCode: string | null = null;
    try {
      const firstCheck = await validatePushEndpoint(
        subscription.endpoint,
        dependencies.resolveDns,
      );
      if (!firstCheck.safe) {
        failureCode = "endpoint_security";
        throw new Error("Endpoint rejected");
      }

      const preSendCheck = await validatePushEndpoint(
        subscription.endpoint,
        dependencies.resolveDns,
      );
      if (
        !preSendCheck.safe
        || preSendCheck.addresses.slice().sort().join(",")
          !== firstCheck.addresses.slice().sort().join(",")
      ) {
        failureCode = "endpoint_rebinding";
        throw new Error("Endpoint changed");
      }

      const sender = dependencies.sendNotification ?? (async (pushSubscription) => {
        await webPush.sendNotification(
          pushSubscription,
          REMINDER_TEXT,
          {
            TTL: 0,
            urgency: "normal",
            topic: "zygal-hourly-reminder",
            agent: createPinnedHttpsAgent(preSendCheck.addresses),
          },
        );
      });
      await sender({
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh_key,
          auth: subscription.auth_key,
        },
      });

      const secondCheck = await validatePushEndpoint(
        subscription.endpoint,
        dependencies.resolveDns,
      );
      if (
        !secondCheck.safe
        || secondCheck.addresses.slice().sort().join(",")
          !== firstCheck.addresses.slice().sort().join(",")
      ) {
        failureCode = "endpoint_rebinding";
        throw new Error("Endpoint changed");
      }

      const { error: sentError, data: markedSent } = await supabase.rpc(
        "mark_hourly_reminder_sent",
        {
          p_profile_id: subscription.profile_id,
          p_scheduled_hour: scheduledHour,
        },
      );
      if (sentError || markedSent !== true) {
        failureCode = "delivery_state_write";
        throw new Error("Could not record delivery");
      }
      counts.sent++;
    } catch (error) {
      if (failureCode === null) {
        const status = (error as { statusCode?: unknown }).statusCode;
        if (status === 404) failureCode = "provider_404";
        else if (status === 410) failureCode = "provider_410";
        else if (status === 429) failureCode = "provider_429";
        else if (typeof status === "number" && status >= 500) failureCode = "provider_5xx";
        else failureCode = "provider_failure";
      }

      try {
        const { error: markFailedError } = await supabase.rpc(
          "mark_hourly_reminder_failed",
          {
            p_profile_id: subscription.profile_id,
            p_scheduled_hour: scheduledHour,
            p_failure_code: failureCode,
          },
        );
        if (markFailedError) {
          console.error("Could not record failed hourly push reminder");
        }
      } catch {
        console.error("Could not record failed hourly push reminder");
      }

      if (failureCode === "provider_404" || failureCode === "provider_410") {
        try {
          const { error: disableError } = await supabase.rpc(
            "disable_push_subscription_if_endpoint_matches",
            {
              p_profile_id: subscription.profile_id,
              p_endpoint: subscription.endpoint,
            },
          );
          if (disableError) {
            console.error("Could not disable expired push subscription");
          }
        } catch {
          console.error("Could not disable expired push subscription");
        }
      }
      counts.failed++;
    }
  }

  return counts;
}

export async function handleHourlyPushRequest(req: Request): Promise<Response> {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const cronSecret = Deno.env.get("HOURLY_PUSH_CRON_SECRET");
  if (!cronSecret || cronSecret.length < 32) {
    console.error("Hourly push scheduler secret is not configured");
    return json({ error: "Server configuration error" }, 500);
  }
  const suppliedSecret = req.headers.get("x-cron-secret");
  if (!suppliedSecret || !constantTimeEqual(suppliedSecret, cronSecret)) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    if (!await parseEmptyJsonObject(req)) {
      return json({ error: "Request body must be an empty JSON object" }, 400);
    }
  } catch {
    return json({ error: "Invalid request body" }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT");
  if (
    !supabaseUrl
    || !serviceRoleKey
    || !vapidPrivateKey
    || !vapidPublicKey
    || !vapidSubject
  ) {
    console.error("Hourly push reminder server configuration is incomplete");
    return json({ error: "Server configuration error" }, 500);
  }

  let scheduledHour: string;
  try {
    scheduledHour = deriveScheduledHour(new Date());
  } catch {
    return json({ error: "Could not determine scheduled hour" }, 500);
  }

  const now = new Date();
  if (now.getUTCMinutes() !== 30 || now.getUTCSeconds() > 5) {
    return json({ error: "Scheduler invocation is stale or incorrectly aligned" }, 409);
  }

  try {
    webPush.setVapidDetails(
      vapidSubject,
      vapidPublicKey,
      vapidPrivateKey,
    );
  } catch {
    console.error("Hourly push VAPID configuration is invalid");
    return json({ error: "Server configuration error" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  try {
    const counts = await processHourlyPush(supabase, scheduledHour);
    return json({ counts });
  } catch {
    console.error("Unexpected hourly push reminder failure");
    return json({ error: "Internal server error" }, 500);
  }
}

if (import.meta.main && Deno.env.get("HOURLY_PUSH_TEST_MODE") !== "1") {
  Deno.serve(handleHourlyPushRequest);
}
