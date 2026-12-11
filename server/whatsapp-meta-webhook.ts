import { createHmac, timingSafeEqual } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { insertNewMessages } from './message-store.js'
import { processStudentInboundMessages } from './student-auto-reply.js'
import { isWhatsAppEnabled } from '../lib/whatsapp-feature.js'

declare const process: { env: Record<string, string | undefined> }

export const config = { api: { bodyParser: false } }

type Lead = { id: string; whatsapp_number: string }
type Contact = { id: string; phone: string; tags: string[] }

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

function remoteError(body: unknown, fallback: string) {
  if (!isRecord(body)) return fallback
  if (typeof body.message === 'string') return body.message
  if (isRecord(body.error) && typeof body.error.message === 'string') return body.error.message
  return fallback
}

async function responseJson(response: Response, provider: string) {
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(`${provider} request failed (${response.status}): ${remoteError(body, `${provider} returned an error.`)}`)
  }
  return body
}

function normalizePhone(value: string) {
  return value.replace(/\D/g, '')
}

const courseEnquiryPattern = /\b(?:courses?|internships?|training|programs?|programmes?|admissions?|fees?|tuition|enrol(?:l)?ment|enroll|enrol|apply|application|artificial intelligence|agentic(?:\s+ai)?|a\.?i\.?|full[\s-]?stack|iot|embedded|electronics)\b/i
const applicantIntentPattern = /\b(?:i(?:'m| am) interested|interested in|want to join|would like to join|want to apply|would like to apply|apply for|please enroll|please enrol|sign me up|keen to join)\b/i
const confirmedIntentPattern = /^\s*(?:(?:yes|okay|ok|sure)[,!\s]+)?confirmed(?:[.! ]*$|[,;]\s*(?:and\s+)?(?:i|we)\b|\s+(?:and\s+)?(?:i|we)\b)|\b(?:i confirm|i have confirmed (?:my )?(?:place|seat|enrollment|enrolment)|i(?:'m| am) ready to join|i(?:'m| am) happy to join|i(?:'ll| will) join|count me in|i accept(?:ed)? (?:the )?offer|enroll me|enrol me)\b/i
const cancellationIntentPattern = /\b(?:can't|cannot|won't|will not|unable to|not able to)\s+(?:join|attend|enroll|enrol|continue|make it)\b|\bnot interested\b|\b(?:cancel|withdraw|drop out)\b.{0,50}\b(?:application|enrollment|enrolment|course|internship|joining|seat)\b|\bno longer joining\b/i

export function isCourseEnquiry(body: string) {
  return courseEnquiryPattern.test(body)
}

export function classifyStudentIntent(body: string, hasCourseContext: boolean): 'applicant' | 'confirmed' | 'cancelled' | null {
  if (!hasCourseContext && !isCourseEnquiry(body)) return null
  if (cancellationIntentPattern.test(body)) return 'cancelled'
  if (confirmedIntentPattern.test(body)) return 'confirmed'
  if (applicantIntentPattern.test(body) && isCourseEnquiry(body)) return 'applicant'
  return null
}

function messageBody(message: Record<string, unknown>) {
  const type = typeof message.type === 'string' ? message.type : 'message'
  if (type === 'text' && isRecord(message.text) && typeof message.text.body === 'string') {
    return message.text.body.trim().slice(0, 20000)
  }
  if (type === 'interactive' && isRecord(message.interactive)) {
    const interactive = message.interactive
    if (isRecord(interactive.button_reply) && typeof interactive.button_reply.title === 'string') return interactive.button_reply.title
    if (isRecord(interactive.list_reply) && typeof interactive.list_reply.title === 'string') return interactive.list_reply.title
  }
  if (type === 'image' || type === 'video' || type === 'document') {
    const media = isRecord(message[type]) ? message[type] : null
    if (media && typeof media.caption === 'string' && media.caption.trim()) return media.caption.trim().slice(0, 20000)
  }
  if (type === 'reaction' && isRecord(message.reaction) && typeof message.reaction.emoji === 'string') {
    return `Reacted ${message.reaction.emoji}`
  }
  return `[WhatsApp ${type} message]`
}

function displayName(value: Record<string, unknown>, phone: string) {
  if (Array.isArray(value.contacts)) {
    const match = value.contacts.find(contact =>
      isRecord(contact) && typeof contact.wa_id === 'string' && normalizePhone(contact.wa_id) === phone)
    if (isRecord(match) && isRecord(match.profile) && typeof match.profile.name === 'string' && match.profile.name.trim()) {
      return match.profile.name.trim().slice(0, 120)
    }
  }
  return `WhatsApp lead ${phone.slice(-4)}`
}

async function ingestNewCourseMessage(
  base: string,
  serviceKey: string,
  values: { name: string; phone: string; body: string; externalId: string },
) {
  const response = await fetch(`${base}/rest/v1/rpc/ingest_message`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      p_channel: 'wa',
      p_name: values.name,
      p_email: null,
      p_phone: `+${values.phone}`,
      p_company: null,
      p_body: values.body,
      p_external_id: values.externalId,
    }),
  })
  const contactId: unknown = await responseJson(response, 'Supabase')
  if (typeof contactId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(contactId)) {
    throw new Error('Supabase returned an unexpected WhatsApp lead contact ID.')
  }
  return contactId
}

async function updateContactTags(base: string, serviceKey: string, contactId: string, tags: string[]) {
  const response = await fetch(`${base}/rest/v1/contacts?id=eq.${encodeURIComponent(contactId)}`, {
    method: 'PATCH',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({ tags }),
  })
  await responseJson(response, 'Could not update WhatsApp lead status')
}

async function updateLeadEnrollment(base: string, serviceKey: string, leadId: string, isEnrolled: boolean) {
  const response = await fetch(`${base}/rest/v1/student_leads?id=eq.${encodeURIComponent(leadId)}`, {
    method: 'PATCH',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({ is_enrolled: isEnrolled }),
  })
  const rows: unknown = await responseJson(response, 'Could not update student confirmation')
  if (!Array.isArray(rows) || !isRecord(rows[0]) || rows[0].id !== leadId || rows[0].is_enrolled !== isEnrolled) {
    throw new Error('Supabase did not confirm the student status update.')
  }
}

function verifySignature(req: any, appSecret: string) {
  const rawBody = typeof req.rawBody === 'string' ? req.rawBody : ''
  const signature = req.headers?.['x-hub-signature-256']
  if (!rawBody || typeof signature !== 'string' || !signature.startsWith('sha256=')) return false
  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`
  const actualBytes = Buffer.from(signature)
  const expectedBytes = Buffer.from(expected)
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes)
}

async function parseRawBody(req: any) {
  if (typeof req.rawBody === 'string') return true
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > 1024 * 1024) return false
    chunks.push(bytes)
  }
  const rawBody = Buffer.concat(chunks).toString('utf8')
  try {
    req.rawBody = rawBody
    req.body = JSON.parse(rawBody || '{}')
    return true
  } catch {
    return false
  }
}

export default async function handler(req: any, res: any) {
  if (!isWhatsAppEnabled()) {
    if (req.method === 'POST') return json(res, { ok: true, disabled: true })
    return json(res, { error: 'WhatsApp webhook processing is disabled.' }, 410)
  }
  const verifyToken = String(process.env.META_WHATSAPP_VERIFY_TOKEN || '')
  if (req.method === 'GET') {
    if (!verifyToken) return json(res, { error: 'Meta webhook verification is not configured.' }, 503)
    const params = new URL(String(req.url || ''), 'http://localhost').searchParams
    const challenge = params.get('hub.challenge')
    if (params.get('hub.mode') !== 'subscribe'
      || params.get('hub.verify_token') !== verifyToken
      || !challenge) {
      return json(res, { error: 'Meta webhook verification failed.' }, 403)
    }
    return res.status(200).setHeader('Content-Type', 'text/plain').send(challenge)
  }
  if (req.method !== 'POST') return json(res, { error: 'Method not allowed.' }, 405)

  if (!await parseRawBody(req)) return json(res, { error: 'Meta sent an invalid or oversized WhatsApp payload.' }, 400)
  const appSecret = String(process.env.META_WHATSAPP_APP_SECRET || '')
  if (!appSecret) return json(res, { error: 'Meta webhook signature validation is not configured.' }, 503)
  if (!verifySignature(req, appSecret)) return json(res, { error: 'Invalid Meta webhook signature.' }, 401)

  const payload: unknown = req.body
  if (!isRecord(payload) || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
    return json(res, { error: 'Meta sent an unexpected WhatsApp webhook payload.' }, 400)
  }

  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  const phoneNumberId = String(process.env.META_WHATSAPP_PHONE_NUMBER_ID || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !serviceKey || !/^\d+$/.test(phoneNumberId)) {
    return json(res, { error: 'Meta inbound sync requires Supabase server credentials and META_WHATSAPP_PHONE_NUMBER_ID.' }, 503)
  }
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }

  try {
    const leadResponse = await fetch(`${base}/rest/v1/student_leads?${new URLSearchParams({
      select: 'id,whatsapp_number',
      whatsapp_number: 'not.is.null',
    })}`, { headers })
    const leadRows: unknown = await responseJson(leadResponse, 'Supabase')
    if (!Array.isArray(leadRows)) throw new Error('Supabase returned student leads with an unexpected shape.')
    const leadsByPhone = new Map<string, Lead>()
    for (const value of leadRows) {
      if (!isRecord(value) || typeof value.id !== 'string' || typeof value.whatsapp_number !== 'string') continue
      const phone = normalizePhone(value.whatsapp_number)
      if (phone && !leadsByPhone.has(phone)) {
        leadsByPhone.set(phone, { id: value.id, whatsapp_number: phone })
      }
    }

    let contactRows: unknown = []
    const contactResponse = await fetch(`${base}/rest/v1/contacts?${new URLSearchParams({
      select: 'id,phone,tags',
      phone: 'not.is.null',
    })}`, { headers })
    try {
      contactRows = await responseJson(contactResponse, 'Supabase')
    } catch (error) {
      const contactsTableMissing = error instanceof Error
        && error.message.includes("Supabase request failed (404): Could not find the table 'public.contacts' in the schema cache")
      if (!contactsTableMissing) throw error
    }
    if (!Array.isArray(contactRows)) throw new Error('Supabase returned CRM contacts with an unexpected shape.')
    const contactsByPhone = new Map<string, Contact>()
    for (const value of contactRows) {
      if (!isRecord(value) || typeof value.id !== 'string' || typeof value.phone !== 'string') continue
      const phone = normalizePhone(value.phone)
      if (phone && !contactsByPhone.has(phone)) {
        contactsByPhone.set(phone, {
          id: value.id,
          phone,
          tags: Array.isArray(value.tags) ? value.tags.filter((tag): tag is string => typeof tag === 'string') : [],
        })
      }
    }

    const leadMessages: Record<string, string>[] = []
    const contactMessages: Record<string, string>[] = []
    const leadEnrollmentUpdates = new Map<string, boolean>()
    const contactTagUpdates = new Map<string, string[]>()
    let newlyIngestedMessages = 0
    let ignored = 0
    for (const entry of payload.entry) {
      if (!isRecord(entry) || !Array.isArray(entry.changes)) continue
      for (const change of entry.changes) {
        if (!isRecord(change) || change.field !== 'messages' || !isRecord(change.value)) continue
        const value = change.value
        if (!isRecord(value.metadata) || value.metadata.phone_number_id !== phoneNumberId) continue
        if (!Array.isArray(value.messages)) continue
        for (const message of value.messages) {
          if (!isRecord(message) || typeof message.id !== 'string' || typeof message.from !== 'string') continue
          const phone = normalizePhone(message.from)
          if (!phone) continue
          const body = messageBody(message)
          if (!body) continue
          const timestamp = typeof message.timestamp === 'string' ? Number(message.timestamp) : Number.NaN
          const createdAt = Number.isFinite(timestamp) ? new Date(timestamp * 1000).toISOString() : new Date().toISOString()
          const lead = leadsByPhone.get(phone)
          let contact = contactsByPhone.get(phone)
          if (lead) {
            leadMessages.push({
              student_lead_id: lead.id,
              direction: 'in',
              channel: 'wa',
              body,
              external_id: message.id,
              created_at: createdAt,
            })
            const intent = classifyStudentIntent(body, true)
            if (intent === 'confirmed') leadEnrollmentUpdates.set(lead.id, true)
            if (intent === 'cancelled') leadEnrollmentUpdates.set(lead.id, false)
          } else if (!contact && !isCourseEnquiry(body)) {
            ignored++
            continue
          } else {
            if (!contact) {
              const contactId = await ingestNewCourseMessage(base, serviceKey, {
                name: displayName(value, phone),
                phone,
                body,
                externalId: message.id,
              })
              contact = { id: contactId, phone, tags: ['New'] }
              contactsByPhone.set(phone, contact)
              newlyIngestedMessages++
            } else {
              contactMessages.push({
                contact_id: contact.id,
                direction: 'in',
                channel: 'wa',
                body,
                external_id: message.id,
                created_at: createdAt,
              })
            }

            const hadCourseContext = contact.tags.some(tag =>
              ['WhatsApp lead', 'Applicant', 'Confirmed student'].includes(tag))
            const courseMessage = isCourseEnquiry(body)
            const intent = classifyStudentIntent(body, hadCourseContext || courseMessage)
            const previousTags = contact.tags
            const tags = new Set(previousTags)
            if (courseMessage) tags.add('WhatsApp lead')
            if (intent === 'applicant') tags.add('Applicant')
            if (intent === 'confirmed') {
              tags.add('Applicant')
              tags.add('Confirmed student')
            }
            if (intent === 'cancelled') {
              const wasApplicant = tags.has('Applicant') || tags.has('Confirmed student')
              tags.delete('Confirmed student')
              if (wasApplicant) tags.add('Applicant')
            }
            contact.tags = [...tags]
            if (contact.tags.length !== previousTags.length
              || contact.tags.some((tag, index) => tag !== previousTags[index])) {
              contactTagUpdates.set(contact.id, contact.tags)
            }
          }
        }
      }
    }

    const savedLeads = await insertNewMessages(base, serviceKey, 'student_lead_messages', leadMessages)
    const savedContacts = await insertNewMessages(base, serviceKey, 'messages', contactMessages)
    for (const [leadId, isEnrolled] of leadEnrollmentUpdates) {
      await updateLeadEnrollment(base, serviceKey, leadId, isEnrolled)
    }
    for (const [contactId, tags] of contactTagUpdates) {
      await updateContactTags(base, serviceKey, contactId, tags)
    }
    const autoReplies = await processStudentInboundMessages(base, serviceKey, leadMessages)
    return json(res, { ok: true, received: savedLeads + savedContacts + newlyIngestedMessages, ignored, autoReplies })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected Meta WhatsApp webhook error.'
    return json(res, { error: message }, 502)
  }
}
