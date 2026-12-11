import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/gmail-sync.ts'

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code
      return this
    },
    setHeader() {
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

test('explains how to recover from an unauthorized Gmail OAuth client', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    GMAIL_SENDER_EMAIL: process.env.GMAIL_SENDER_EMAIL,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.GMAIL_CLIENT_ID = 'test-client-id'
  process.env.GMAIL_CLIENT_SECRET = 'test-client-secret'
  process.env.GMAIL_REFRESH_TOKEN = 'test-refresh-token'
  process.env.GMAIL_SENDER_EMAIL = 'sender@example.com'
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'unauthorized_client' }), { status: 401 })

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 502)
    assert.match(response.body.error, /GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are from the same OAuth client/)
    assert.match(response.body.error, /restart the CRM dev server/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('explains how to recover from a rejected Gmail refresh token', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    GMAIL_SENDER_EMAIL: process.env.GMAIL_SENDER_EMAIL,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.GMAIL_CLIENT_ID = 'test-client-id'
  process.env.GMAIL_CLIENT_SECRET = 'test-client-secret'
  process.env.GMAIL_REFRESH_TOKEN = 'test-refresh-token'
  process.env.GMAIL_SENDER_EMAIL = 'sender@example.com'
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: 'invalid_grant',
    error_description: 'Token has been expired or revoked.',
  }), { status: 400 })

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 502)
    assert.match(response.body.error, /expired, revoked, or was issued for a different OAuth client/)
    assert.match(response.body.error, /gmail\.readonly and gmail\.send scopes/)
    assert.match(response.body.error, /Testing mode/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('explains how to fix a missing Gmail sync state table', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    GMAIL_SENDER_EMAIL: process.env.GMAIL_SENDER_EMAIL,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.GMAIL_CLIENT_ID = 'test-client-id'
  process.env.GMAIL_CLIENT_SECRET = 'test-client-secret'
  process.env.GMAIL_REFRESH_TOKEN = 'test-refresh-token'
  process.env.GMAIL_SENDER_EMAIL = 'sender@example.com'
  globalThis.fetch = async input => String(input) === 'https://oauth2.googleapis.com/token'
    ? new Response(JSON.stringify({ access_token: 'test-access-token' }))
    : new Response(JSON.stringify({
      message: "Could not find the table 'public.student_gmail_sync_state' in the schema cache",
    }), { status: 404 })

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 502)
    assert.match(response.body.error, /Run supabase\/student-auto-replies\.sql/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('imports Gmail replies for website leads and CRM contacts', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    GMAIL_SENDER_EMAIL: process.env.GMAIL_SENDER_EMAIL,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
  }
  const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
  const externalId = 'gmail-reply-id'
  const contactId = 'c0c57f87-d4c2-48de-9ae3-fbbcc715985b'
  const contactExternalId = 'gmail-contact-reply-id'
  const requests = []
  let contactsTableMissing = false
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.GMAIL_CLIENT_ID = 'test-client-id'
  process.env.GMAIL_CLIENT_SECRET = 'test-client-secret'
  process.env.GMAIL_REFRESH_TOKEN = 'test-refresh-token'
  process.env.GMAIL_SENDER_EMAIL = 'sender@example.com'
  process.env.GROQ_API_KEY = 'test-groq-key'
  let jobStatus = 'pending'
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    requests.push({ url, options })
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }))
    }
    if (url.includes('/rest/v1/student_gmail_sync_state?')) {
      return new Response(JSON.stringify([{ last_successful_sync_at: new Date(Date.now() - 60000).toISOString() }]))
    }
    if (url.includes('/rest/v1/student_gmail_sync_state?id=eq.primary')) return new Response(null, { status: 204 })
    if (url.includes('/rest/v1/student_leads?')) {
      if (new URL(url).searchParams.get('select')?.startsWith('full_name')) {
        return new Response(JSON.stringify([{
          full_name: 'Student',
          interested_domain: 'AI',
          duration: '12 Weeks',
          email_address: 'student@example.com',
          whatsapp_number: '+919876543210',
          whatsapp_opt_out_at: null,
        }]))
      }
      return new Response(JSON.stringify([{ id: leadId, email_address: 'student@example.com' }]))
    }
    if (url.includes('/rest/v1/contacts?')) {
      if (contactsTableMissing) {
        return new Response(JSON.stringify({
          code: 'PGRST205',
          message: "Could not find the table 'public.contacts' in the schema cache",
        }), { status: 404 })
      }
      return new Response(JSON.stringify([{ id: contactId, email: 'contact@example.com' }]))
    }
    if (url.includes('/users/me/messages?')) {
      return new Response(JSON.stringify({ messages: [{ id: externalId }, { id: contactExternalId }] }))
    }
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      return new Response(JSON.stringify({ id: 'gmail-auto-reply-id' }))
    }
    if (url.endsWith(`/messages/${externalId}?format=full`) || url.endsWith(`/messages/${contactExternalId}?format=full`)) {
      const isContactMessage = url.endsWith(`/messages/${contactExternalId}?format=full`)
      return new Response(JSON.stringify({
        id: isContactMessage ? contactExternalId : externalId,
        internalDate: String(Date.now()),
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: isContactMessage ? 'Contact <contact@example.com>' : 'Student <student@example.com>' },
            { name: 'Subject', value: isContactMessage ? 'Re: Follow up' : 'Re: Internship application' },
          ],
          body: { data: Buffer.from(isContactMessage ? 'Thanks for your email.' : 'I would like to know the next steps.', 'utf8').toString('base64url') },
        },
      }))
    }
    if (url.startsWith('https://example.supabase.co/rest/v1/student_auto_reply_jobs') && options.method === 'POST') {
      return new Response(null, { status: 201 })
    }
    if (url.includes('/rest/v1/student_auto_reply_jobs?select=')) {
      return new Response(JSON.stringify([{ id: 'auto-reply-job', status: jobStatus }]))
    }
    if (url.includes('/rest/v1/student_auto_reply_jobs?id=')) {
      if (options.method === 'PATCH') {
        const values = JSON.parse(options.body)
        if (values.status === 'processing') {
          jobStatus = 'processing'
          return new Response(JSON.stringify([{ id: 'auto-reply-job' }]))
        }
        jobStatus = values.status
      }
      return new Response(null, { status: 204 })
    }
    if (url.includes('/rest/v1/rpc/search_knowledge')) return new Response(JSON.stringify([]))
    if (url.startsWith('https://example.supabase.co/rest/v1/student_lead_messages?')) {
      const params = new URL(url).searchParams
      if (params.get('external_id') === `eq.${externalId}`) {
        return new Response(JSON.stringify([{
          id: 'student-message-row-id',
          student_lead_id: leadId,
          channel: 'em',
          subject: 'Re: Internship application',
          body: 'I would like to know the next steps.',
          external_id: externalId,
        }]))
      }
      return options.method === 'POST'
        ? new Response(null, { status: 201 })
        : new Response(JSON.stringify([]))
    }
    if (url.startsWith('https://example.supabase.co/rest/v1/messages?')) {
      return options.method === 'POST'
        ? new Response(null, { status: 201 })
        : new Response(JSON.stringify([]))
    }
    if (url === 'https://example.supabase.co/rest/v1/student_lead_messages') return new Response(null, { status: 201 })
    if (url === 'https://example.supabase.co/rest/v1/messages') return new Response(null, { status: 201 })
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { ok: true, synced: 2 })
    const gmailListRequest = requests.find(request => request.url.includes('/users/me/messages?'))
    assert.match(new URL(gmailListRequest.url).searchParams.get('q'), /from:\(student@example\.com OR contact@example\.com\)/)
    const leadInsert = requests.find(request => request.url.startsWith('https://example.supabase.co/rest/v1/student_lead_messages') && request.options.method === 'POST')
    const [savedLeadMessage] = JSON.parse(leadInsert.options.body)
    assert.equal(savedLeadMessage.student_lead_id, leadId)
    assert.equal(savedLeadMessage.direction, 'in')
    assert.equal(savedLeadMessage.channel, 'em')
    assert.equal(savedLeadMessage.external_id, externalId)
    assert.equal(savedLeadMessage.subject, 'Re: Internship application')
    assert.equal(savedLeadMessage.body, 'I would like to know the next steps.')
    assert.ok(requests.some(request => request.url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'))
    const autoReplyLog = requests.find(request => request.url === 'https://example.supabase.co/rest/v1/student_lead_messages'
      && request.options.method === 'POST'
      && JSON.parse(request.options.body).direction === 'out')
    assert.equal(JSON.parse(autoReplyLog.options.body).channel, 'em')
    assert.match(JSON.parse(autoReplyLog.options.body).body, /counsellor will follow up/)
    assert.equal(jobStatus, 'sent')
    const contactInsert = requests.find(request => request.url.startsWith('https://example.supabase.co/rest/v1/messages') && request.options.method === 'POST')
    const [savedContactMessage] = JSON.parse(contactInsert.options.body)
    assert.equal(savedContactMessage.contact_id, contactId)
    assert.equal(savedContactMessage.direction, 'in')
    assert.equal(savedContactMessage.channel, 'em')
    assert.equal(savedContactMessage.external_id, contactExternalId)
    assert.equal(savedContactMessage.subject, 'Re: Follow up')
    assert.equal(savedContactMessage.body, 'Thanks for your email.')

    contactsTableMissing = true
    const fallbackResponse = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, fallbackResponse)
    assert.equal(fallbackResponse.statusCode, 200)
    assert.deepEqual(fallbackResponse.body, { ok: true, synced: 1 })
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
