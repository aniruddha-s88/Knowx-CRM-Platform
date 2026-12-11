declare const process: { env: Record<string, string | undefined> }
import { authorizeCrmRequest } from '../lib/request-auth.js'

type FollowupRow = {
  id: string
  student_lead_id: string
  step: number
  due_at: string
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled'
  attempt_count: number
  updated_at: string
  sent_at: string | null
  ai_subject: string | null
  ai_body: string | null
  last_error: string | null
}

type LeadRow = {
  id: string
  full_name: string
  email_address: string | null
  interested_domain: string
  duration: string
  email_automation_mode: 'app' | 'n8n'
  welcome_email_status: 'pending' | 'sending' | 'sent' | 'failed'
  course_email_status: 'pending' | 'sending' | 'sent' | 'failed'
  email_opt_out_at: string | null
  submitted_at: string
}

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function serviceConfig() {
  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim().replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !key) {
    throw new Error('Email follow-ups need SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in apps/crm/.env.')
  }
  return { base, key }
}

async function readRows<T>(base: string, key: string, table: string, params: URLSearchParams): Promise<T[]> {
  let response: Response
  try {
    response = await fetch(`${base}/rest/v1/${table}?${params}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
  } catch (error) {
    throw new Error(`Could not reach Supabase: ${error instanceof Error ? error.message : 'Network request failed.'}`)
  }
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = isRecord(result) && typeof result.message === 'string'
      ? result.message
      : `Supabase returned ${response.status}.`
    throw new Error(`Could not load ${table}: ${detail}`)
  }
  if (!Array.isArray(result)) throw new Error(`Supabase returned an unexpected ${table} response.`)
  return result as T[]
}

export default async function handler(req: any, res: any) {
  const authorization = await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method !== 'GET') return json(res, { error: 'Method not allowed.' }, 405)

  try {
    const { base, key } = serviceConfig()
    const followupParams = new URLSearchParams({
      select: 'id,student_lead_id,step,due_at,status,attempt_count,updated_at,sent_at,ai_subject,ai_body,last_error',
      order: 'due_at.desc',
      limit: '500',
    })
    const followups = await readRows<FollowupRow>(base, key, 'student_lead_email_followups', followupParams)
    const leadParams = new URLSearchParams({
      select: 'id,full_name,email_address,interested_domain,duration,email_automation_mode,welcome_email_status,course_email_status,email_opt_out_at,submitted_at',
      order: 'submitted_at.desc',
      limit: '500',
    })
    const recentLeads = await readRows<LeadRow>(base, key, 'student_leads', leadParams)
    const recentLeadIds = new Set(recentLeads.map(lead => lead.id))
    const missingLeadIds = Array.from(new Set(followups.map(item => item.student_lead_id)))
      .filter(id => !recentLeadIds.has(id))
    const associatedLeads = missingLeadIds.length
      ? await readRows<LeadRow>(base, key, 'student_leads', new URLSearchParams({
        select: 'id,full_name,email_address,interested_domain,duration,email_automation_mode,welcome_email_status,course_email_status,email_opt_out_at,submitted_at',
        id: `in.(${missingLeadIds.join(',')})`,
      }))
      : []
    const leads = [...recentLeads, ...associatedLeads]
    const leadsById = new Map(leads.map(lead => [lead.id, lead]))
    const followupCountByLead = new Map<string, number>()
    for (const item of followups) {
      followupCountByLead.set(item.student_lead_id, (followupCountByLead.get(item.student_lead_id) || 0) + 1)
    }
    const n8nLeads = recentLeads.filter(lead => lead.email_automation_mode === 'n8n')
    const courseEmailSent = recentLeads.filter(lead => lead.course_email_status === 'sent')
    const optedOut = courseEmailSent.filter(lead => lead.email_opt_out_at !== null)

    return json(res, {
      followups: followups.map(item => ({
        ...item,
        lead: leadsById.get(item.student_lead_id) || null,
      })),
      leads: recentLeads.map(lead => ({
        ...lead,
        followup_count: followupCountByLead.get(lead.id) || 0,
      })),
      diagnostics: {
        totalLeads: recentLeads.length,
        n8nLeads: n8nLeads.length,
        courseEmailSent: courseEmailSent.length,
        optedOut: optedOut.length,
        eligibleToSchedule: courseEmailSent.length - optedOut.length,
      },
    })
  } catch (error) {
    return json(res, { error: error instanceof Error ? error.message : 'Could not load email follow-ups.' }, 502)
  }
}
