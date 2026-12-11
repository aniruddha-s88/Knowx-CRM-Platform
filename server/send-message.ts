declare const process: { env: Record<string, string | undefined> }
declare const Buffer: { from(value: string, encoding?: string): { toString(encoding: string): string } }
import { authorizeCrmRequest } from '../lib/request-auth.js'
import { isWhatsAppEnabled } from '../lib/whatsapp-feature.js'

type Channel = 'wa' | 'em'
type Contact = { id: string; name: string; phone?: string | null; email?: string | null }

class ProviderRejected extends Error {}
class DeliveryUnconfirmed extends Error {}
type MetaWhatsAppConfig = { accessToken: string; phoneNumberId: string; graphApiVersion: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const json = (res: any, body: unknown, status = 200) =>
  res.status(status).setHeader('Content-Type', 'application/json').json(body)

function remoteError(body: unknown, fallback: string) {
  if (!isRecord(body)) return fallback
  if (typeof body.message === 'string') return body.message
  if (isRecord(body.error) && typeof body.error.message === 'string') return body.error.message
  if (typeof body.error === 'string') return body.error
  return fallback
}

function getMetaWhatsAppConfig(): MetaWhatsAppConfig | null {
  const accessToken = String(process.env.META_WHATSAPP_ACCESS_TOKEN || '')
  const phoneNumberId = String(process.env.META_WHATSAPP_PHONE_NUMBER_ID || '')
  const graphApiVersion = String(process.env.META_GRAPH_API_VERSION || '')
  if (!accessToken || !/^\d+$/.test(phoneNumberId) || !/^v\d+\.\d+$/.test(graphApiVersion)) return null
  return { accessToken, phoneNumberId, graphApiVersion }
}

async function updateMessage(base: string, key: string, id: string, values: Record<string, string>) {
  const params = new URLSearchParams({ id: `eq.${id}` })
  const response = await fetch(`${base}/rest/v1/messages?${params}`, {
    method: 'PATCH',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(values),
  })
  return response.ok
}

async function sendWhatsApp(phone: string, text: string) {
  const config = getMetaWhatsAppConfig()
  if (!config) throw new Error('Meta WhatsApp is not configured. Set META_WHATSAPP_ACCESS_TOKEN, META_WHATSAPP_PHONE_NUMBER_ID, and META_GRAPH_API_VERSION in apps/crm/.env.')
  const recipient = phone.replace(/\D/g, '')
  if (recipient.length < 8 || recipient.length > 15) throw new Error('This contact does not have a valid international WhatsApp number.')

  let response: Response
  try {
    response = await fetch(`https://graph.facebook.com/${config.graphApiVersion}/${config.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'text',
        text: { body: text },
      }),
    })
  } catch (error) {
    throw new DeliveryUnconfirmed(error instanceof Error ? error.message : 'Network request failed.')
  }
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new ProviderRejected(`Meta WhatsApp send failed: ${remoteError(result, `Meta returned ${response.status}.`)}`)
  const messages = isRecord(result) && Array.isArray(result.messages) ? result.messages : []
  const message = messages[0]
  if (!isRecord(message) || typeof message.id !== 'string') {
    throw new DeliveryUnconfirmed('Meta accepted the WhatsApp request but returned no message ID.')
  }
  return message.id
}

export async function sendGmail(recipient: string, subject: string, text: string) {
  const clientId = String(process.env.GMAIL_CLIENT_ID || '')
  const clientSecret = String(process.env.GMAIL_CLIENT_SECRET || '')
  const refreshToken = String(process.env.GMAIL_REFRESH_TOKEN || '')
  const sender = String(process.env.GMAIL_SENDER_EMAIL || '')
  if (!clientId || !clientSecret || !refreshToken || !sender) {
    throw new Error('Gmail is not configured. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, and GMAIL_SENDER_EMAIL in apps/crm/.env.')
  }

  let tokenResponse: Response
  try {
    tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    })
  } catch (error) {
    throw new ProviderRejected(`Gmail authorization failed: ${error instanceof Error ? error.message : 'Network request failed.'}`)
  }
  const tokenResult: unknown = await tokenResponse.json().catch(() => null)
  if (!tokenResponse.ok || !isRecord(tokenResult) || typeof tokenResult.access_token !== 'string') {
    throw new ProviderRejected(`Gmail authorization failed: ${remoteError(tokenResult, `Google returned ${tokenResponse.status}.`)}`)
  }

  const encodedSubject = Buffer.from(subject, 'utf8').toString('base64')
  const rawMessage = [
    `From: ${sender}`,
    `To: ${recipient}`,
    `Subject: =?UTF-8?B?${encodedSubject}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
  ].join('\r\n')
  const raw = Buffer.from(rawMessage, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  let response: Response
  try {
    response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenResult.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
    })
  } catch (error) {
    throw new DeliveryUnconfirmed(error instanceof Error ? error.message : 'Network request failed.')
  }
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) throw new ProviderRejected(`Gmail send failed: ${remoteError(result, `Google returned ${response.status}.`)}`)
  return isRecord(result) && typeof result.id === 'string' ? result.id : ''
}

export default async function handler(req: any, res: any) {
  const authorization = await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method !== 'POST') return json(res, { error: 'Method not allowed.' }, 405)

  const body = req.body as Record<string, unknown> | undefined
  const requestPath = String(req.url || '').split('?')[0]
  if (requestPath === '/api/crm/whatsapp/send') {
    if (!isWhatsAppEnabled()) return json(res, { error: 'WhatsApp messaging is disabled.' }, 410)
    const phone = typeof body?.to === 'string' ? body.to : ''
    const text = typeof body?.message === 'string' ? body.message.trim() : ''
    const recipient = phone.replace(/\D/g, '')
    if (recipient.length < 8 || recipient.length > 15) {
      return json(res, { error: 'Enter a valid recipient number with country code.' }, 400)
    }
    if (!text || text.length > 4096) {
      return json(res, { error: 'Message text must be between 1 and 4096 characters.' }, 400)
    }
    if (!getMetaWhatsAppConfig()) {
      return json(res, { error: 'Meta WhatsApp is not configured. Set META_WHATSAPP_ACCESS_TOKEN, META_WHATSAPP_PHONE_NUMBER_ID, and META_GRAPH_API_VERSION in apps/crm/.env.' }, 503)
    }
    try {
      const messageId = await sendWhatsApp(phone, text)
      return json(res, { sent: true, messageId })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The provider request failed.'
      if (error instanceof DeliveryUnconfirmed) {
        return json(res, { error: `${message} Delivery could not be confirmed; check the provider before retrying.` }, 502)
      }
      return json(res, { error: message }, 502)
    }
  }

  const channel = body?.channel
  const contactId = typeof body?.contactId === 'string' ? body.contactId : ''
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  const subject = typeof body?.subject === 'string' ? body.subject.replace(/[\r\n]/g, ' ').trim() : ''
  if (channel !== 'wa' && channel !== 'em') return json(res, { error: 'Choose WhatsApp or Email to send a message.' }, 400)
  if (channel === 'wa' && !isWhatsAppEnabled()) return json(res, { error: 'WhatsApp messaging is disabled.' }, 410)
  if (!text || text.length > 4096) return json(res, { error: 'Message text must be between 1 and 4096 characters.' }, 400)
  if (channel === 'em' && (!subject || subject.length > 200)) return json(res, { error: 'Enter an email subject of 1 to 200 characters.' }, 400)
  if (channel === 'wa' && !getMetaWhatsAppConfig()) {
    return json(res, { error: 'Meta WhatsApp is not configured. Set META_WHATSAPP_ACCESS_TOKEN, META_WHATSAPP_PHONE_NUMBER_ID, and META_GRAPH_API_VERSION in apps/crm/.env.' }, 503)
  }
  if (channel === 'em' && (!process.env.GMAIL_CLIENT_ID || !process.env.GMAIL_CLIENT_SECRET || !process.env.GMAIL_REFRESH_TOKEN || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(process.env.GMAIL_SENDER_EMAIL || '')))) {
    return json(res, { error: 'Gmail is not configured. Set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, and a valid GMAIL_SENDER_EMAIL in apps/crm/.env.' }, 503)
  }

  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  if (!base || !key) return json(res, { error: 'Sending CRM messages requires SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY in apps/crm/.env.' }, 503)

  const studentLeadMatch = /^student:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(contactId)
  if (studentLeadMatch) {
    const leadParams = new URLSearchParams({
      select: 'email_address,whatsapp_number',
      id: `eq.${studentLeadMatch[1]}`,
      limit: '1',
    })
    let leadResponse: Response
    try {
      leadResponse = await fetch(`${base}/rest/v1/student_leads?${leadParams}`, {
        headers: { apikey: key, Authorization: `Bearer ${key}` },
      })
    } catch (error) {
      return json(res, { error: `Could not load the website lead: ${error instanceof Error ? error.message : 'Network request failed.'}` }, 502)
    }
    if (!leadResponse.ok) {
      const detail = await leadResponse.json().catch(() => null)
      return json(res, {
        error: `Could not load the website lead (${leadResponse.status}): ${remoteError(detail, 'Supabase returned an error.')}`,
      }, 502)
    }
    const leadRows: unknown = await leadResponse.json()
    const lead = Array.isArray(leadRows) ? leadRows[0] : undefined
    if (!isRecord(lead)) return json(res, { error: 'This website lead no longer exists. Reload the CRM and try again.' }, 404)

    let delivery: () => Promise<string>
    if (channel === 'wa') {
      const phone = typeof lead.whatsapp_number === 'string' ? lead.whatsapp_number : ''
      const recipient = phone.replace(/\D/g, '')
      if (recipient.length < 8 || recipient.length > 15) return json(res, { error: 'This lead does not have a valid international WhatsApp number.' }, 400)
      delivery = () => sendWhatsApp(phone, text)
    } else {
      const email = typeof lead.email_address === 'string' ? lead.email_address : ''
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, { error: 'This lead does not have a valid email address.' }, 400)
      delivery = () => sendGmail(email, subject, text)
    }

    let externalId: string
    try {
      externalId = await delivery()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The provider request failed.'
      if (error instanceof DeliveryUnconfirmed) {
        return json(res, { error: `${message} Delivery could not be confirmed; check the provider before retrying.` }, 502)
      }
      return json(res, { error: message }, 502)
    }

    let warning: string | undefined
    try {
      const historyResponse = await fetch(`${base}/rest/v1/student_lead_messages`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({
          student_lead_id: studentLeadMatch[1],
          direction: 'out',
          channel,
          subject: channel === 'em' ? subject : null,
          body: text,
          external_id: externalId || null,
        }),
      })
      if (!historyResponse.ok) {
        const detail: unknown = await historyResponse.json().catch(() => null)
        warning = `Message sent, but CRM history could not be updated: ${remoteError(detail, `Supabase returned ${historyResponse.status}.`)}`
      }
    } catch (error) {
      warning = `Message sent, but CRM history could not be updated: ${error instanceof Error ? error.message : 'Network request failed.'}`
    }
    return json(res, {
      sent: true,
      warning,
    })
  }

  const isContactId = (value: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  let resolvedContactId = contactId
  if (!isContactId(resolvedContactId)) {
    return json(res, { error: 'This lead is not linked to a CRM contact.' }, 409)
  }

  const contactParams = new URLSearchParams({ select: 'id,name,phone,email', id: `eq.${resolvedContactId}` })
  let contactResponse: Response
  try {
    contactResponse = await fetch(`${base}/rest/v1/contacts?${contactParams}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
  } catch (error) {
    return json(res, { error: `Could not reach Supabase: ${error instanceof Error ? error.message : 'Network request failed.'}` }, 502)
  }
  if (!contactResponse.ok) {
    const detail = await contactResponse.json().catch(() => null)
    return json(res, {
      error: `Could not load the CRM contact (${contactResponse.status}): ${remoteError(detail, 'Supabase returned an error.')}`,
    }, 502)
  }
  const contacts: unknown = await contactResponse.json()
  const contact = Array.isArray(contacts) ? contacts[0] as Contact | undefined : undefined
  if (!contact || contact.id !== resolvedContactId) return json(res, { error: 'The selected CRM contact no longer exists. Reload the CRM and try again.' }, 404)

  let delivery: () => Promise<string>
  if (channel === 'wa') {
    if (!contact.phone) return json(res, { error: 'This contact has no WhatsApp number.' }, 400)
    const recipient = contact.phone.replace(/\D/g, '')
    if (recipient.length < 8 || recipient.length > 15) return json(res, { error: 'This contact does not have a valid international WhatsApp number.' }, 400)
    delivery = () => sendWhatsApp(contact.phone!, text)
  } else {
    if (!contact.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) return json(res, { error: 'This contact has no valid email address.' }, 400)
    delivery = () => sendGmail(contact.email!, subject, text)
  }

  const insertResponse = await fetch(`${base}/rest/v1/messages`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({
      contact_id: contact.id,
      direction: 'out',
      channel,
      subject: channel === 'em' ? subject : null,
      body: text,
      status: 'queued',
    }),
  })
  const inserted: unknown = await insertResponse.json().catch(() => null)
  const messageRow = Array.isArray(inserted) ? inserted[0] : undefined
  if (!insertResponse.ok || !isRecord(messageRow) || typeof messageRow.id !== 'string') {
    return json(res, { error: `Could not queue the message in the CRM (${insertResponse.status}). It was not sent.` }, 502)
  }

  let externalId: string
  try {
    externalId = await delivery()
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The provider request failed.'
    if (error instanceof ProviderRejected) {
      await updateMessage(base, key, messageRow.id, { status: 'failed' }).catch(() => false)
      return json(res, { error: message }, 502)
    }
    if (error instanceof DeliveryUnconfirmed) {
      return json(res, { error: `${message} Delivery could not be confirmed; check the provider before retrying.` }, 502)
    }
    return json(res, { error: message }, 502)
  }

  const persisted = await updateMessage(base, key, messageRow.id, {
    status: 'sent',
    ...(externalId ? { external_id: externalId } : {}),
  }).catch(() => false)
  return json(res, {
    sent: true,
    warning: persisted ? undefined : 'The provider accepted the message, but CRM status could not be updated.',
  })
}
