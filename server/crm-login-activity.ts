declare const process: { env: Record<string, string | undefined> }

import { authenticateCrmUser } from '../lib/request-auth.js'

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

type LoginEvent = { id: string; email: string; signed_in_at: string }

function supabaseConfig() {
  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim().replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !key) return null
  return { base, key }
}

function serviceHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  }
}

function missingTable(response: Response, detail: string) {
  return response.status === 404 || /crm_login_events|PGRST20[45]|schema cache/i.test(detail)
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET' && req.method !== 'POST') return json(res, { error: 'Method not allowed.' }, 405)

  const authentication = await authenticateCrmUser(req)
  if (!authentication.authorized) {
    return json(res, { error: authentication.error }, authentication.status)
  }
  if (!authentication.user.email) {
    return json(res, { error: 'The signed-in Supabase user has no email address.' }, 401)
  }

  const config = supabaseConfig()
  if (!config) {
    return json(res, { error: 'Login activity needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.' }, 503)
  }

  if (req.method === 'POST') {
    let response: Response
    try {
      response = await fetch(`${config.base}/rest/v1/crm_login_events`, {
        method: 'POST',
        headers: { ...serviceHeaders(config.key), Prefer: 'return=minimal' },
        body: JSON.stringify({
          user_id: authentication.user.id,
          email: authentication.user.email,
        }),
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network request failed.'
      return json(res, { error: `Could not record CRM sign-in: ${message}` }, 502)
    }

    if (!response.ok) {
      const detail = await response.text()
      if (missingTable(response, detail)) {
        return json(res, { error: 'Login activity is not installed. Run supabase/crm-login-audit.sql in the Supabase SQL Editor.' }, 503)
      }
      return json(res, { error: `Could not record CRM sign-in (${response.status}).` }, 502)
    }
    return json(res, { recorded: true }, 201)
  }

  const adminEmail = String(process.env.CRM_ADMIN_EMAIL || '').trim().toLowerCase()
  if (!adminEmail) {
    return json(res, { error: 'Set CRM_ADMIN_EMAIL in the CRM server environment to enable the admin login history.' }, 503)
  }
  if (authentication.user.email.trim().toLowerCase() !== adminEmail) {
    return json(res, { error: 'Admin access is required to view CRM sign-in history.' }, 403)
  }

  let response: Response
  try {
    const params = new URLSearchParams({
      select: 'id,email,signed_in_at',
      order: 'signed_in_at.desc',
      limit: '100',
    })
    response = await fetch(`${config.base}/rest/v1/crm_login_events?${params}`, {
      headers: serviceHeaders(config.key),
      cache: 'no-store',
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network request failed.'
    return json(res, { error: `Could not load CRM sign-in history: ${message}` }, 502)
  }

  if (!response.ok) {
    const detail = await response.text()
    if (missingTable(response, detail)) {
      return json(res, { error: 'Login activity is not installed. Run supabase/crm-login-audit.sql in the Supabase SQL Editor.' }, 503)
    }
    return json(res, { error: `Could not load CRM sign-in history (${response.status}).` }, 502)
  }

  const events: unknown = await response.json().catch(() => null)
  if (!Array.isArray(events) || !events.every((event): event is LoginEvent =>
    typeof event === 'object' && event !== null
      && 'id' in event && typeof event.id === 'string'
      && 'email' in event && typeof event.email === 'string'
      && 'signed_in_at' in event && typeof event.signed_in_at === 'string')) {
    return json(res, { error: 'Supabase returned an invalid CRM sign-in history response.' }, 502)
  }
  return json(res, { events })
}
