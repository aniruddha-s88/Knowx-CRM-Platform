declare const process: { env: Record<string, string | undefined> }
import { authorizeCrmRequest } from '../lib/request-auth.ts'

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export default async function handler(req: any, res: any) {
  const authorization = await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method !== 'POST') return json(res, { error: 'Method not allowed.' }, 405)

  const body = isRecord(req.body) ? req.body : {}
  const type = body.type
  const id = typeof body.id === 'string' ? body.id : ''
  if ((type !== 'student_lead' && type !== 'contact')
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return json(res, { error: 'A valid CRM conversation is required.' }, 400)
  }

  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !key) {
    return json(res, { error: 'Marking conversations read requires Supabase server credentials in apps/crm/.env.' }, 503)
  }

  const table = type === 'student_lead' ? 'student_leads' : 'contacts'
  const unreadColumn = type === 'student_lead' ? 'unread_count' : 'unread'
  const params = new URLSearchParams({ id: `eq.${id}` })
  let response: Response
  try {
    response = await fetch(`${base}/rest/v1/${table}?${params}`, {
      method: 'PATCH',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({ [unreadColumn]: 0 }),
    })
  } catch (error) {
    return json(res, { error: `Could not update the conversation: ${error instanceof Error ? error.message : 'Network request failed.'}` }, 502)
  }
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = isRecord(result) && typeof result.message === 'string'
      ? result.message
      : `Supabase returned ${response.status}.`
    if (type === 'student_lead' && detail.includes('unread_count') && detail.toLowerCase().includes('column')) {
      return json(res, {
        error: 'The CRM inbox database update is missing or not refreshed. Run supabase/crm-inbox.sql in the Supabase SQL Editor, then reload the CRM.',
      }, 503)
    }
    return json(res, { error: `Could not mark the conversation read: ${detail}` }, 502)
  }
  if (!Array.isArray(result) || !result.length) return json(res, { error: 'The selected conversation no longer exists.' }, 404)
  return json(res, { ok: true })
}
