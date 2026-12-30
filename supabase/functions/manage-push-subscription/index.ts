import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeadersBase = {
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

export function parseAllowedOrigins(
  raw = Deno.env.get("PUSH_CORS_ALLOWED_ORIGINS"),
): Set<string> {
  if (!raw) return new Set();

  return new Set(
    raw
      .split(",")
      .map((origin) => origin.trim())
      .filter((origin) => {
        try {
          const url = new URL(origin);
          if (
            origin === "*"
            || url.origin !== origin
            || url.pathname !== "/"
            || url.search !== ""
            || url.hash !== ""
            || url.username !== ""
            || url.password !== ""
          ) {
            return false;
          }

          if (url.protocol === "https:") return true;
          if (url.protocol !== "http:") return false;

          const hostname = url.hostname.toLowerCase();
          const normalizedHostname = hostname.startsWith("[")
            && hostname.endsWith("]")
            ? hostname.slice(1, -1)
            : hostname;
          const ipv4Parts = normalizedHostname.split(".");
          const isLoopbackIpv4 = (
            ipv4Parts.length === 4
            && ipv4Parts[0] === "127"
            && ipv4Parts.slice(1).every((part) =>
              /^\d{1,3}$/.test(part) && Number(part) <= 255
            )
          );
          return (
            normalizedHostname === "localhost"
            || isLoopbackIpv4
            || normalizedHostname === "::1"
          );
        } catch {
          return false;
        }
      }),
  );
}

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = { ...corsHeadersBase };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json",
    },
  });
}

function isValidHttpsEndpoint(value: string): boolean {
  if (
    value.length > 2048
    || value !== value.trim()
    || /[\u0000-\u0020\u007f<>"]/.test(value)
  ) {
    return false;
  }

  if (!/^https:\/\/[^/]+(?:[/?][^\s<>"]*)?$/.test(value)) {
    return false;
  }

  try {
    const url = new URL(value);
    return (
      url.protocol === "https:"
      && url.hostname.length > 0
      && url.username === ""
      && url.password === ""
    );
  } catch {
    return false;
  }
}

export async function handlePushSubscriptionRequest(req: Request): Promise<Response> {
  const origin = req.headers.get("Origin");
  const allowedOrigins = parseAllowedOrigins();

  // CORS is a browser policy, not server-side authentication.
  // Requests without Origin are allowed through normal Bearer authentication.
  if (origin && !allowedOrigins.has(origin)) {
    if (req.method === "OPTIONS") {
      return new Response("Forbidden origin", {
        status: 403,
        headers: corsHeadersBase,
      });
    }
    return json({ error: "Origin not allowed" }, 403);
  }

  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: corsHeaders(origin),
    });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, origin);
  }

  const authHeader = req.headers.get("Authorization");
  const bearerMatch = authHeader?.match(/^Bearer\s+(\S+)$/i);
  if (!bearerMatch) {
    return json({ error: "Authentication required" }, 401, origin);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON request" }, 400, origin);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "Invalid request" }, 400, origin);
  }

  const payload = body as Record<string, unknown>;
  if (typeof payload.action !== "string") {
    return json({ error: "Invalid action" }, 400, origin);
  }

  const action = payload.action.trim();
  if (action !== "register" && action !== "disable" && action !== "status") {
    return json({ error: "Invalid action" }, 400, origin);
  }

  if (action === "register") {
    const allowedKeys = new Set([
      "action",
      "endpoint",
      "p256dh_key",
      "auth_key",
    ]);
    if (
      Object.keys(payload).some((key) => !allowedKeys.has(key))
      || !Object.prototype.hasOwnProperty.call(payload, "endpoint")
      || !Object.prototype.hasOwnProperty.call(payload, "p256dh_key")
      || !Object.prototype.hasOwnProperty.call(payload, "auth_key")
    ) {
      return json({ error: "Invalid subscription request" }, 400, origin);
    }
  } else if (
    Object.keys(payload).some((key) => key !== "action")
  ) {
    return json({ error: "Invalid action request" }, 400, origin);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Required server configuration is missing");
    return json({ error: "Server configuration error" }, 500, origin);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const { data: userData, error: authError } = await supabase.auth.getUser(
    bearerMatch[1],
  );
  if (authError || !userData.user) {
    return json({ error: "Invalid or expired login session" }, 401, origin);
  }

  const profileId = userData.user.id;
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("is_active")
    .eq("id", profileId)
    .maybeSingle();

  if (profileError) {
    console.error("Employee profile lookup failed");
    return json({ error: "Could not verify employee profile" }, 500, origin);
  }
  if (!profile) {
    return json({ error: "Employee profile not found" }, 403, origin);
  }
  if (profile.is_active !== true) {
    return json({ error: "Employee account is inactive" }, 403, origin);
  }

  if (action === "status") {
    const { data, error: rpcError } = await supabase.rpc(
      "has_enabled_push_subscription",
      { p_profile_id: profileId },
    );
    if (rpcError) {
      console.error("Push subscription status RPC failed");
      return json({ error: "Could not check push subscription status" }, 500, origin);
    }

    const enabled = data === true;
    return json({ enabled }, 200, origin);
  }

  if (action === "disable") {
    const { error: rpcError } = await supabase.rpc(
      "disable_push_subscription",
      { p_profile_id: profileId },
    );
    if (rpcError) {
      console.error("Disable push subscription RPC failed");
      return json({ error: "Could not disable push subscription" }, 500, origin);
    }
    return json({ ok: true, disabled: true }, 200, origin);
  }

  if (typeof payload.endpoint !== "string") {
    return json({ error: "Invalid push subscription endpoint" }, 400, origin);
  }
  if (
    typeof payload.p256dh_key !== "string"
    || typeof payload.auth_key !== "string"
  ) {
    return json({ error: "Invalid push subscription keys" }, 400, origin);
  }

  const endpoint = payload.endpoint.trim();
  const p256dhKey = payload.p256dh_key.trim();
  const authKey = payload.auth_key.trim();

  if (!isValidHttpsEndpoint(endpoint)) {
    return json({ error: "Invalid push subscription endpoint" }, 400, origin);
  }
  if (
    p256dhKey.length === 0
    || p256dhKey.length > 512
  ) {
    return json({ error: "Invalid push subscription key" }, 400, origin);
  }
  if (
    authKey.length === 0
    || authKey.length > 512
  ) {
    return json({ error: "Invalid push subscription key" }, 400, origin);
  }

  const { error: rpcError } = await supabase.rpc(
    "replace_push_subscription",
    {
      p_profile_id: profileId,
      p_endpoint: endpoint,
      p_p256dh_key: p256dhKey,
      p_auth_key: authKey,
    },
  );
  if (rpcError) {
    console.error("Replace push subscription RPC failed");
    return json({ error: "Could not register push subscription" }, 500, origin);
  }

  return json({ ok: true, registered: true }, 200, origin);
}

if (import.meta.main) {
  Deno.serve(handlePushSubscriptionRequest);
}
