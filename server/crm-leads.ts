declare const process: { env: Record<string, string | undefined> }
import { authorizeCrmRequest } from '../lib/request-auth.js'

type Lead = {
  id: string
  full_name: string
  email_address?: string | null
  college_university: string
  whatsapp_number: string
  engineering_branch: string
  duration: string
  is_enrolled?: boolean
  submitted_at?: string
  created_at?: string
  unread_count?: number
}

type StudentLeadMessage = {
  id: string
  student_lead_id: string
  direction: 'in' | 'out'
  channel: 'wa' | 'em'
  body: string
  subject?: string | null
  created_at: string
  external_id?: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

function isLead(value: unknown): value is Lead {
  if (!isRecord(value)) return false
  return typeof value.id === 'string'
    && typeof value.full_name === 'string'
    && (value.email_address === undefined || value.email_address === null || typeof value.email_address === 'string')
    && typeof value.college_university === 'string'
    && typeof value.whatsapp_number === 'string'
    && typeof value.engineering_branch === 'string'
    && typeof value.duration === 'string'
    && (value.is_enrolled === undefined || typeof value.is_enrolled === 'boolean')
    && (value.unread_count === undefined || typeof value.unread_count === 'number')
    && (value.submitted_at === undefined || typeof value.submitted_at === 'string')
    && (value.created_at === undefined || typeof value.created_at === 'string')
}

export default async function handler(req: any, res: any) {
  const authorization = await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method !== 'GET') return json(res, { error: 'Method not allowed.' }, 405)

  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/$/, '')
  const anonKey = String(process.env.VITE_SUPABASE_ANON_KEY || '')
  const userToken = typeof req.headers?.authorization === 'string' ? req.headers.authorization : `Bearer ${anonKey}`
  if (!base || !anonKey) {
    return json(res, { error: 'Local CRM lead access requires VITE_SUPABASE_URL (or SUPABASE_URL) and VITE_SUPABASE_ANON_KEY in apps/crm/.env.' }, 503)
  }

  const columns = 'id,full_name,college_university,whatsapp_number,engineering_branch,duration'
  const queries = [
    { select: `${columns},email_address,is_enrolled,submitted_at,unread_count`, order: 'submitted_at.desc' },
    { select: `${columns},submitted_at,unread_count`, order: 'submitted_at.desc' },
    { select: `${columns},email_address,created_at,unread_count`, order: 'created_at.desc' },
    { select: `${columns},created_at,unread_count`, order: 'created_at.desc' },
    { select: `${columns},email_address,unread_count` },
    { select: `${columns},unread_count` },
    { select: `${columns},email_address,submitted_at`, order: 'submitted_at.desc' },
    { select: `${columns},submitted_at`, order: 'submitted_at.desc' },
    { select: `${columns},email_address,created_at`, order: 'created_at.desc' },
    { select: `${columns},created_at`, order: 'created_at.desc' },
    { select: `${columns},email_address` },
    { select: columns },
  ]

  for (const query of queries) {
    const params = new URLSearchParams({ select: query.select })
    if (query.order) params.set('order', query.order)
    const url = `${base}/rest/v1/student_leads?${params.toString()}`
    let response: Response
    try {
      response = await fetch(url, {
        headers: {
          apikey: anonKey,
          Authorization: userToken,
        },
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network request failed.'
      return json(res, { error: `Could not reach Supabase: ${message}` }, 502)
    }

    if (!response.ok) {
      const detail = await response.text()
      if (response.status === 400 && detail.toLowerCase().includes('column')) continue
      return json(res, { error: `Could not load student leads from Supabase (${response.status}).` }, 502)
    }

    const rows: unknown = await response.json()
    if (!Array.isArray(rows)) {
      return json(res, { error: 'Supabase returned student leads with an unexpected shape.' }, 502)
    }
    const validRows: Lead[] = rows.filter(isLead)
    if (validRows.length !== rows.length) {
      return json(res, { error: 'Supabase returned student leads with an unexpected shape.' }, 502)
    }

    let messages: StudentLeadMessage[] = []
    let conversationWarning: string | undefined
    const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
    if (validRows.length && serviceKey) {
      const messageParams = new URLSearchParams({
        select: 'id,student_lead_id,direction,channel,body,subject,created_at,external_id',
        student_lead_id: `in.(${validRows.map(row => row.id).join(',')})`,
        order: 'created_at.asc',
      })
      let messagesResponse: Response | null = null
      try {
        messagesResponse = await fetch(`${base}/rest/v1/student_lead_messages?${messageParams}`, {
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
          },
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Network request failed.'
        conversationWarning = `Could not load student lead conversations: ${message}`
      }
      if (messagesResponse && !messagesResponse.ok) {
        const detail: unknown = await messagesResponse.json().catch(() => null)
        const cause = isRecord(detail) && typeof detail.message === 'string'
          ? detail.message
          : `Supabase returned ${messagesResponse.status}.`
        const hint = messagesResponse.status === 404
          ? ' Run supabase/student-lead-messages.sql in the Supabase SQL Editor, then reload the schema.'
          : ''
        conversationWarning = `Could not load student lead conversations: ${cause}.${hint}`
      }
      if (messagesResponse && messagesResponse.ok) {
        const messageRows: unknown = await messagesResponse.json()
        if (!Array.isArray(messageRows)) {
          conversationWarning = 'Supabase returned student lead messages with an unexpected shape.'
        } else {
          const validMessages = messageRows.filter((value): value is StudentLeadMessage => {
            if (!isRecord(value)) return false
            return typeof value.id === 'string'
              && typeof value.student_lead_id === 'string'
              && (value.direction === 'in' || value.direction === 'out')
              && (value.channel === 'wa' || value.channel === 'em')
              && typeof value.body === 'string'
              && (value.subject === undefined || value.subject === null || typeof value.subject === 'string')
              && typeof value.created_at === 'string'
              && (value.external_id === undefined || value.external_id === null || typeof value.external_id === 'string')
          })
          if (validMessages.length !== messageRows.length) {
            conversationWarning = 'Supabase returned student lead messages with an unexpected shape.'
          } else {
            messages = validMessages
          }
        }
      }
    }

    const messagesByLead = new Map<string, StudentLeadMessage[]>()
    for (const message of messages) {
      const leadMessages = messagesByLead.get(message.student_lead_id) || []
      leadMessages.push(message)
      messagesByLead.set(message.student_lead_id, leadMessages)
    }

    const leads = validRows.map(row => {
      const timestamp = row.submitted_at || row.created_at
      return {
        id: row.id,
        full_name: row.full_name,
        email_address: row.email_address || '',
        college_university: row.college_university,
        whatsapp_number: row.whatsapp_number,
        engineering_branch: row.engineering_branch,
        duration: row.duration,
        is_enrolled: row.is_enrolled,
        submitted_at: timestamp,
        unread_count: row.unread_count || 0,
        messages: messagesByLead.get(row.id) || [],
      }
    })
    return json(res, { leads, ...(conversationWarning ? { warning: conversationWarning } : {}) })
  }

  return json(res, { error: 'Could not find a supported timestamp column on student_leads.' }, 502)
}
