import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/send-message.ts'

process.env.WHATSAPP_ENABLED = 'true'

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

test('sends email directly to a student lead without CRM contacts or messages tables', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
    GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
    GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    GMAIL_SENDER_EMAIL: process.env.GMAIL_SENDER_EMAIL,
  }
  const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
  const calls = []
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.GMAIL_CLIENT_ID = 'test-client-id'
  process.env.GMAIL_CLIENT_SECRET = 'test-client-secret'
  process.env.GMAIL_REFRESH_TOKEN = 'test-refresh-token'
  process.env.GMAIL_SENDER_EMAIL = 'sender@example.com'
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    calls.push({ url, options })
    if (url.includes('/student_leads?')) {
      return new Response(JSON.stringify([{
        email_address: 'student@example.com',
        whatsapp_number: '+919876543210',
      }]))
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }))
    }
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      return new Response(JSON.stringify({ id: 'gmail-message-id' }))
    }
    if (url === 'https://example.supabase.co/rest/v1/student_lead_messages') {
      return new Response(null, { status: 201 })
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { contactId: `student:${leadId}`, channel: 'em', subject: 'Next steps', text: 'Hello' },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.sent, true)
    assert.equal(response.body.warning, undefined)
    assert.equal(calls.some(call => call.url.includes('/contacts?') || call.url.includes('/rest/v1/messages')), false)
    const raw = JSON.parse(calls[2].options.body).raw
    assert.match(Buffer.from(raw, 'base64url').toString('utf8'), /To: student@example\.com/)
    const historyCall = calls.find(call => call.url.endsWith('/student_lead_messages'))
    const savedMessage = JSON.parse(historyCall.options.body)
    assert.equal(savedMessage.student_lead_id, leadId)
    assert.equal(savedMessage.direction, 'out')
    assert.equal(savedMessage.external_id, 'gmail-message-id')
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('sends WhatsApp messages through Meta and records student-lead history', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    META_WHATSAPP_ACCESS_TOKEN: process.env.META_WHATSAPP_ACCESS_TOKEN,
    META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    META_GRAPH_API_VERSION: process.env.META_GRAPH_API_VERSION,
  }
  const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
  const accessToken = 'test-meta-access-token'
  const phoneNumberId = '123456789012345'
  const externalId = 'wamid.test-message-id'
  const calls = []
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.META_WHATSAPP_ACCESS_TOKEN = accessToken
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = phoneNumberId
  process.env.META_GRAPH_API_VERSION = 'v25.0'
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    calls.push({ url, options })
    if (url.includes('/student_leads?')) {
      return new Response(JSON.stringify([{ whatsapp_number: '+919876543210' }]))
    }
    if (url === `https://graph.facebook.com/v25.0/${phoneNumberId}/messages`) {
      return new Response(JSON.stringify({ messages: [{ id: externalId, message_status: 'accepted' }] }), { status: 200 })
    }
    if (url === 'https://example.supabase.co/rest/v1/student_lead_messages') {
      return new Response(null, { status: 201 })
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { contactId: `student:${leadId}`, channel: 'wa', text: 'Hello from the CRM' },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.sent, true)
    const sendCall = calls.find(call => call.url.includes('graph.facebook.com'))
    assert.equal(sendCall.options.headers.Authorization, `Bearer ${accessToken}`)
    assert.deepEqual(JSON.parse(sendCall.options.body), {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '919876543210',
      type: 'text',
      text: { body: 'Hello from the CRM' },
    })
    const historyCall = calls.find(call => call.url.endsWith('/student_lead_messages'))
    const savedMessage = JSON.parse(historyCall.options.body)
    assert.equal(savedMessage.student_lead_id, leadId)
    assert.equal(savedMessage.direction, 'out')
    assert.equal(savedMessage.channel, 'wa')
    assert.equal(savedMessage.external_id, externalId)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('sends a direct WhatsApp test message to the requested number', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    META_WHATSAPP_ACCESS_TOKEN: process.env.META_WHATSAPP_ACCESS_TOKEN,
    META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    META_GRAPH_API_VERSION: process.env.META_GRAPH_API_VERSION,
  }
  const calls = []
  process.env.META_WHATSAPP_ACCESS_TOKEN = 'test-meta-access-token'
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = '123456789012345'
  process.env.META_GRAPH_API_VERSION = 'v25.0'
  globalThis.fetch = async (input, options = {}) => {
    calls.push({ url: String(input), options })
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.test-message-id' }] }))
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      url: '/api/crm/whatsapp/send',
      socket: { remoteAddress: '127.0.0.1' },
      body: { to: '+91 98765 43210', message: 'Hello from the test endpoint' },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { sent: true, messageId: 'wamid.test-message-id' })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://graph.facebook.com/v25.0/123456789012345/messages')
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '919876543210',
      type: 'text',
      text: { body: 'Hello from the test endpoint' },
    })
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('rejects invalid numbers on the direct WhatsApp test endpoint', async () => {
  const originalFetch = globalThis.fetch
  let fetchCalled = false
  globalThis.fetch = async () => {
    fetchCalled = true
    throw new Error('Fetch should not be called for invalid input.')
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      url: '/api/crm/whatsapp/send',
      socket: { remoteAddress: '127.0.0.1' },
      body: { to: 'invalid', message: 'Hello' },
    }, response)
    assert.equal(response.statusCode, 400)
    assert.match(response.body.error, /valid recipient number/)
    assert.equal(fetchCalled, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('blocks WhatsApp sends when the feature flag is disabled', async () => {
  const originalEnabled = process.env.WHATSAPP_ENABLED
  const originalFetch = globalThis.fetch
  process.env.WHATSAPP_ENABLED = 'false'
  globalThis.fetch = async () => {
    throw new Error('No provider call should happen while WhatsApp is disabled.')
  }
  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { contactId: 'student:9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44', channel: 'wa', text: 'Hello' },
    }, response)
    assert.equal(response.statusCode, 410)
    assert.deepEqual(response.body, { error: 'WhatsApp messaging is disabled.' })
  } finally {
    if (originalEnabled === undefined) delete process.env.WHATSAPP_ENABLED
    else process.env.WHATSAPP_ENABLED = originalEnabled
    globalThis.fetch = originalFetch
  }
})
