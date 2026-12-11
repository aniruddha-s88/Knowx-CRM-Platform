declare const process: { env: Record<string, string | undefined> }
import { authorizeCrmRequest } from '../lib/request-auth.ts'

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export default async function handler(req: any, res: any) {
  const authorization = await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method !== 'POST') return json(res, { error: 'Method not allowed.' }, 405)

  const body = req.body
  const leadId = isRecord(body) && typeof body.leadId === 'string' ? body.leadId : ''
  const isEnrolled = isRecord(body) ? body.isEnrolled : undefined
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(leadId)) {
    return json(res, { error: 'A valid student lead ID is required.' }, 400)
  }
  if (typeof isEnrolled !== 'boolean') {
    return json(res, { error: 'Enrollment status must be true or false.' }, 400)
  }

  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim().replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !key) {
    return json(res, { error: 'Updating enrollment requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in apps/crm/.env.' }, 503)
  }

  const params = new URLSearchParams({ id: `eq.${leadId}`, select: 'id,is_enrolled' })
  let response: Response
  try {
    response = await fetch(`${base}/rest/v1/student_leads?${params}`, {
      method: 'PATCH',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({ is_enrolled: isEnrolled }),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Network request failed.'
    return json(res, { error: `Could not update enrollment in Supabase: ${message}` }, 502)
  }

  if (!response.ok) {
    const detail = await response.text()
    if (response.status === 400 && /is_enrolled|column/i.test(detail)) {
      return json(res, { error: 'Enrollment tracking is not installed. Run supabase/student-enrollment.sql in the Supabase SQL Editor, then try again.' }, 503)
    }
    return json(res, { error: `Could not update enrollment in Supabase (${response.status}).` }, 502)
  }

  const rows: unknown = await response.json().catch(() => null)
  if (!Array.isArray(rows)) return json(res, { error: 'Supabase returned an unexpected enrollment update response.' }, 502)
  if (!rows.length) return json(res, { error: 'Student lead was not found.' }, 404)
  if (!isRecord(rows[0]) || rows[0].id !== leadId || rows[0].is_enrolled !== isEnrolled) {
    return json(res, { error: 'Supabase did not confirm the enrollment update.' }, 502)
  }

  return json(res, { leadId, isEnrolled })
}
