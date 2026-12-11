import { insertNewMessages } from './message-store.js'
import { processStudentInboundMessages } from './student-auto-reply.js'
import { authorizeCrmRequest } from '../lib/request-auth.js'

declare const process: { env: Record<string, string | undefined> }
declare const Buffer: {
  from(value: string, encoding?: string): { toString(encoding: string): string }
}

type GmailPayload = {
  mimeType?: unknown
  headers?: unknown
  body?: unknown
  parts?: unknown
}
type Lead = { id: string; email_address: string }
type Contact = { id: string; email: string }

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function remoteError(body: unknown, fallback: string) {
  if (!isRecord(body)) return fallback
  if (typeof body.message === 'string') return body.message
  if (isRecord(body.error) && typeof body.error.message === 'string') return body.error.message
  if (typeof body.error === 'string') return body.error
  return fallback
}

async function responseJson(response: Response, provider: string) {
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = remoteError(body, `${provider} returned ${response.status}.`)
    if (provider === 'Gmail OAuth' && isRecord(body) && body.error === 'unauthorized_client') {
      throw new Error('Google rejected the Gmail OAuth client. Verify that GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are from the same OAuth client, and that the refresh token was authorized with that client. After correcting the credentials, restart the CRM dev server.')
    }
    if (provider === 'Gmail OAuth' && isRecord(body) && body.error === 'invalid_grant') {
      throw new Error('Gmail refresh token is expired, revoked, or was issued for a different OAuth client. Re-authorize Gmail with the same client ID and the gmail.readonly and gmail.send scopes, then update GMAIL_REFRESH_TOKEN in apps/crm/.env. OAuth apps in Testing mode may issue refresh tokens that expire after 7 days.')
    }
    if ((response.status === 401 || response.status === 403)
      && provider === 'Gmail'
      && /insufficient authentication scopes|insufficientpermissions/i.test(detail)) {
      throw new Error(`${provider} denied inbox access. Re-authorize Gmail with the gmail.readonly scope. ${detail}`)
    }
    throw new Error(`${provider} request failed (${response.status}): ${detail}`)
  }
  return body
}

async function gmailAccessToken() {
  const clientId = String(process.env.GMAIL_CLIENT_ID || '')
  const clientSecret = String(process.env.GMAIL_CLIENT_SECRET || '')
  const refreshToken = String(process.env.GMAIL_REFRESH_TOKEN || '')
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Gmail reply sync needs GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN in apps/crm/.env.')
  }

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  })
  const body = await responseJson(response, 'Gmail OAuth')
  if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) {
    throw new Error('Google OAuth did not return an access token.')
  }
  return body.access_token
}

function header(payload: GmailPayload, name: string) {
  if (!Array.isArray(payload.headers)) return ''
  const item = payload.headers.find(value =>
    isRecord(value) && typeof value.name === 'string' && value.name.toLowerCase() === name.toLowerCase())
  return isRecord(item) && typeof item.value === 'string' ? item.value : ''
}

function senderAddress(value: string) {
  const address = value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]
  return address?.toLowerCase() || ''
}

function decodePart(data: string) {
  return Buffer.from(data, 'base64url').toString('utf8')
}

function cleanEmailReply(value: string) {
  const lines = value.replace(/\r/g, '').split('\n')
  const quotedHistoryStart = lines.findIndex((line, index) => index > 0 && (
    /^\s*On .+\bwrote:\s*$/i.test(line)
    || /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i.test(line)
    || /^\s*From:\s*.+$/i.test(line)
    || /^\s*>/.test(line)
  ))
  return lines.slice(0, quotedHistoryStart < 0 ? lines.length : quotedHistoryStart)
    .join('\n')
    .trim()
    .slice(0, 20000)
}

function textBody(payload: GmailPayload) {
  let plain = ''
  let html = ''
  const visit = (part: unknown) => {
    if (!isRecord(part)) return
    const mimeType = typeof part.mimeType === 'string' ? part.mimeType : ''
    const body = isRecord(part.body) ? part.body : null
    if (body && typeof body.data === 'string') {
      const decoded = decodePart(body.data)
      if (mimeType === 'text/plain' && !plain) plain = decoded
      if (mimeType === 'text/html' && !html) html = decoded
    }
    if (Array.isArray(part.parts)) part.parts.forEach(visit)
  }
  visit(payload)
  const htmlText = html
    .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi, ' ')
    .replace(/<div[^>]*class=["'][^"']*(?:gmail_quote|yahoo_quoted)[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
  return cleanEmailReply(plain || htmlText)
}

let currentSync: Promise<number> | null = null

async function saveSyncCursor(base: string, key: string, timestamp: number) {
  const response = await fetch(`${base}/rest/v1/student_gmail_sync_state?id=eq.primary`, {
    method: 'PATCH',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ last_successful_sync_at: new Date(timestamp).toISOString() }),
  })
  await responseJson(response, 'Supabase')
}

async function syncReplies() {
  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !serviceKey) {
    throw new Error('Gmail reply sync needs a valid Supabase URL and SUPABASE_SERVICE_ROLE_KEY in apps/crm/.env.')
  }

  const sender = String(process.env.GMAIL_SENDER_EMAIL || '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) {
    throw new Error('GMAIL_SENDER_EMAIL is missing or invalid in apps/crm/.env.')
  }
  const token = await gmailAccessToken()
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  const stateResponse = await fetch(`${base}/rest/v1/student_gmail_sync_state?select=last_successful_sync_at&id=eq.primary`, { headers })
  let stateRows: unknown
  try {
    stateRows = await responseJson(stateResponse, 'Supabase')
  } catch (error) {
    if (error instanceof Error && error.message.includes("Could not find the table 'public.student_gmail_sync_state' in the schema cache")) {
      throw new Error('Gmail reply sync is not set up. Run supabase/student-auto-replies.sql in the Supabase SQL Editor, then retry.')
    }
    throw error
  }
  if (!Array.isArray(stateRows) || !isRecord(stateRows[0]) || typeof stateRows[0].last_successful_sync_at !== 'string') {
    throw new Error('Gmail reply automation is not initialized. Run supabase/student-auto-replies.sql.')
  }
  const cursor = Date.parse(stateRows[0].last_successful_sync_at)
  if (!Number.isFinite(cursor)) throw new Error('Supabase returned an invalid Gmail reply sync cursor.')
  const syncStartedAt = Date.now()

  const leadsParams = new URLSearchParams({
    select: 'id,email_address',
    email_address: 'not.is.null',
    order: 'submitted_at.desc',
  })
  const leadsResponse = await fetch(`${base}/rest/v1/student_leads?${leadsParams}`, { headers })
  const leadRows: unknown = await responseJson(leadsResponse, 'Supabase')
  if (!Array.isArray(leadRows)) throw new Error('Supabase returned student leads with an unexpected shape.')
  const leadsByEmail = new Map<string, Lead>()
  for (const value of leadRows) {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.email_address !== 'string') continue
    const email = value.email_address.trim().toLowerCase()
    if (email && !leadsByEmail.has(email)) leadsByEmail.set(email, { id: value.id, email_address: email })
  }

  const contactsParams = new URLSearchParams({ select: 'id,email', email: 'not.is.null' })
  const contactsResponse = await fetch(`${base}/rest/v1/contacts?${contactsParams}`, { headers })
  let contactRows: unknown
  try {
    contactRows = await responseJson(contactsResponse, 'Supabase')
  } catch (error) {
    const contactsTableMissing = error instanceof Error
      && error.message.includes("Supabase request failed (404): Could not find the table 'public.contacts' in the schema cache")
    if (!contactsTableMissing) throw error
    contactRows = []
  }
  if (!Array.isArray(contactRows)) throw new Error('Supabase returned CRM contacts with an unexpected shape.')
  const contactsByEmail = new Map<string, Contact>()
  for (const value of contactRows) {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.email !== 'string') continue
    const email = value.email.trim().toLowerCase()
    if (email && !contactsByEmail.has(email)) contactsByEmail.set(email, { id: value.id, email })
  }
  if (!leadsByEmail.size && !contactsByEmail.size) {
    await saveSyncCursor(base, serviceKey, syncStartedAt)
    return 0
  }

  const after = Math.floor((cursor - 60_000) / 1000)
  const knownAddresses = [...new Set([...leadsByEmail.keys(), ...contactsByEmail.keys()])]
    .filter(email => email !== sender && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
  const messageIds = new Set<string>()
  for (let index = 0; index < knownAddresses.length; index += 20) {
    const addressGroup = knownAddresses.slice(index, index + 20)
    let pageToken = ''
    do {
      const params = new URLSearchParams({
        q: `in:inbox after:${after} from:(${addressGroup.join(' OR ')}) -from:me`,
        maxResults: '100',
      })
      if (pageToken) params.set('pageToken', pageToken)
      const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const page = await responseJson(response, 'Gmail')
      if (!isRecord(page) || (page.messages !== undefined && !Array.isArray(page.messages))) {
        throw new Error('Gmail returned an unexpected message list.')
      }
      for (const message of (page.messages || []) as unknown[]) {
        if (isRecord(message) && typeof message.id === 'string') messageIds.add(message.id)
      }
      pageToken = typeof page.nextPageToken === 'string' ? page.nextPageToken : ''
    } while (pageToken)
  }

  const rows: Record<string, string>[] = []
  const contactMessages: Record<string, string>[] = []
  for (const id of messageIds) {
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const message: unknown = await responseJson(response, 'Gmail')
    if (!isRecord(message) || typeof message.id !== 'string' || !isRecord(message.payload)) continue
    const payload = message.payload as GmailPayload
    const from = senderAddress(header(payload, 'From'))
    const lead = leadsByEmail.get(from)
    const contact = contactsByEmail.get(from)
    if ((!lead && !contact) || from === sender) continue
    const body = textBody(payload)
    if (!body) continue

    const internalDate = Number(message.internalDate)
    const createdAt = Number.isFinite(internalDate) ? new Date(internalDate).toISOString() : new Date().toISOString()
    const subject = header(payload, 'Subject').slice(0, 500)
    if (lead) {
      rows.push({
        student_lead_id: lead.id,
        direction: 'in',
        channel: 'em',
        subject,
        body,
        external_id: message.id,
        created_at: createdAt,
      })
    } else if (contact) {
      contactMessages.push({
        contact_id: contact.id,
        direction: 'in',
        channel: 'em',
        subject,
        body,
        external_id: message.id,
        created_at: createdAt,
      })
    }
  }

  const savedLeads = await insertNewMessages(base, serviceKey, 'student_lead_messages', rows)
  const savedContacts = await insertNewMessages(base, serviceKey, 'messages', contactMessages)
  const autoReplies = await processStudentInboundMessages(base, serviceKey, rows)
  if (autoReplies.failed) console.error(`${autoReplies.failed} automatic email student reply(s) failed.`)
  await saveSyncCursor(base, serviceKey, syncStartedAt)
  return savedLeads + savedContacts
}

export default async function handler(req: any, res: any) {
  const cronSecret = String(process.env.CRON_SECRET || '')
  const isCronRequest = Boolean(cronSecret) && req.headers?.authorization === `Bearer ${cronSecret}`
  const authorization = isCronRequest ? { authorized: true as const } : await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method !== 'POST' && !(req.method === 'GET' && isCronRequest)) return json(res, { error: 'Method not allowed.' }, 405)

  if (!currentSync) currentSync = syncReplies()
  try {
    const synced = await currentSync
    return json(res, { ok: true, synced })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected Gmail sync error.'
    return json(res, { error: message }, 502)
  } finally {
    currentSync = null
  }
}
