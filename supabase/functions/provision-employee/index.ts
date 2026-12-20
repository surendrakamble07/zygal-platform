// Edge Function: provision-employee
// Creates a new employee login (Admin only) and their profile row.
// Runs on the server with the service_role key, which never reaches the browser.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const ALLOWED_ROLES = ['support', 'team_lead', 'admin', 'other']
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function normalizeAllowedPages(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const clean = [...new Set(raw.filter((value): value is string => typeof value === 'string' && value.trim().length > 0))].map((value) => value.trim())
  return clean.length ? clean : null
}

function sanitizeDiagnosticText(value: unknown, privateValues: readonly unknown[]): string | null {
  if (typeof value !== 'string') return null

  let sanitized = value
  for (const privateValue of privateValues) {
    if (typeof privateValue === 'string' && privateValue.length > 0) {
      const escapedValue = privateValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      sanitized = sanitized.replace(new RegExp(escapedValue, 'gi'), '[REDACTED]')
    }
  }

  sanitized = sanitized
    .replace(/Failing row contains \([^)]*\)/gi, 'Failing row contains ([REDACTED])')
    .replace(/Key \(([^)]*)\)=\(([^)]*)\)/gi, 'Key ($1)=([REDACTED])')
    .replace(/\b(phone|mobile(?:_number)?|full[_ ]?name|email|user[_ ]?id)\b\s*[:=]\s*[^,\n;)]*/gi, '$1=[REDACTED]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/(^|[^\w])\+?\d(?:[\s().-]*\d){7,14}(?!\w)/g, '$1[REDACTED_PHONE]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[REDACTED_ID]')
    .replace(/\b(?:service[_ -]?role[_ -]?key|access[_ -]?token|refresh[_ -]?token|api[_ -]?key|secret|password)\b\s*[:=]\s*[^\s,;]+/gi, '[REDACTED_SECRET]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[REDACTED_TOKEN]')

  return sanitized.length > 300 ? `${sanitized.slice(0, 297)}...` : sanitized
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS')
    return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const authHeader = req.headers.get('Authorization')
  if (!authHeader) return json({ error: 'Not signed in.' }, 401)

  // Client bound to the CALLER's own token: used only to check who is calling.
  const callerClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    global: { headers: { Authorization: authHeader } },
  })
  const { data: userData, error: userErr } = await callerClient.auth.getUser()
  if (userErr || !userData.user) return json({ error: 'Not signed in.' }, 401)

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY)

  const { data: callerProfile } = await admin
    .from('profiles')
    .select('role, is_active')
    .eq('id', userData.user.id)
    .maybeSingle()

  if (!callerProfile?.is_active || callerProfile.role !== 'admin') {
    return json({ error: 'Only an Admin can add or change employees.' }, 403)
  }

  let body: {
    action?: string
    email?: string
    full_name?: string
    role?: string
    job_title?: string
    phone?: string | null
    user_id?: string
    is_active?: boolean
    allowed_pages?: string[]
  }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid request.' }, 400)
  }

  if (body.phone !== undefined && body.phone !== null && typeof body.phone !== 'string')
    return json({ error: 'Enter a valid mobile number.' }, 400)

  if (body.action === 'create') {
    const email = (body.email ?? '').trim().toLowerCase()
    const fullName = (body.full_name ?? '').trim()
    const role = body.role ?? 'support'
    const allowedPages = normalizeAllowedPages(body.allowed_pages)

    if (!email || !email.includes('@'))
      return json({ error: 'Enter a valid email address.' }, 400)
    if (!fullName) return json({ error: 'Enter the full name.' }, 400)
    if (!ALLOWED_ROLES.includes(role))
      return json({ error: 'Invalid role.' }, 400)
    if (role === 'other' && (!allowedPages || allowedPages.length === 0))
      return json({ error: 'Limited users need at least one allowed page.' }, 400)

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    })
    if (createErr) {
      const msg = createErr.message.includes('already')
        ? 'This email is already registered.'
        : createErr.message
      return json({ error: msg }, 400)
    }

    const { error: profileErr } = await admin.from('profiles').insert({
      id: created.user.id,
      email,
      full_name: fullName,
      role,
      job_title: body.job_title?.trim() || null,
      phone: body.phone?.trim() || null,
      allowed_pages: role === 'other' ? allowedPages : [],
    })
    if (profileErr) {
      await admin.auth.admin.deleteUser(created.user.id)
      return json({ error: 'Could not save the profile. Please try again.' }, 400)
    }

    return json({ ok: true, user_id: created.user.id })
  }

  if (body.action === 'update') {
    if (!body.user_id) return json({ error: 'Missing user.' }, 400)
    const patch: Record<string, unknown> = {}
    if (body.role) {
      if (!ALLOWED_ROLES.includes(body.role))
        return json({ error: 'Invalid role.' }, 400)
      patch.role = body.role
    }
    if (body.job_title !== undefined)
      patch.job_title = body.job_title?.trim() || null
    if (body.phone !== undefined)
      patch.phone = body.phone?.trim() || null
    if (body.full_name !== undefined) {
      if (!body.full_name.trim())
        return json({ error: 'Name cannot be empty.' }, 400)
      patch.full_name = body.full_name.trim()
    }
    if (body.role === 'other' || body.allowed_pages !== undefined) {
      const allowedPages = normalizeAllowedPages(body.allowed_pages)
      if (!allowedPages || allowedPages.length === 0)
        return json({ error: 'Limited users need at least one allowed page.' }, 400)
      patch.allowed_pages = allowedPages
    } else if (body.role && body.role !== 'other') {
      patch.allowed_pages = []
    }
    const { error } = await admin.from('profiles').update(patch).eq('id', body.user_id)
    if (error) {
      const code = /^[A-Z0-9_-]{1,20}$/i.test(error.code) ? error.code.toUpperCase() : 'UNKNOWN'
      const privateValues = [body.full_name, body.email, body.phone, body.user_id]
      console.error('provision-employee database operation failed', {
        operation: 'profiles.update',
        code,
        message: sanitizeDiagnosticText(error.message, privateValues),
        details: sanitizeDiagnosticText(error.details, privateValues),
        hint: sanitizeDiagnosticText(error.hint, privateValues),
      })
      return json({ error: 'Could not update the employee.' }, 400)
    }
    return json({ ok: true })
  }

  if (body.action === 'set_active') {
    if (!body.user_id || typeof body.is_active !== 'boolean')
      return json({ error: 'Missing data.' }, 400)
    if (body.user_id === userData.user.id && !body.is_active) {
      return json({ error: 'You cannot deactivate your own account.' }, 400)
    }
    const { error } = await admin.from('profiles').update({ is_active: body.is_active }).eq('id', body.user_id)
    if (error) return json({ error: 'Could not update the employee.' }, 400)
    return json({ ok: true })
  }

  return json({ error: 'Unknown action.' }, 400)
})
