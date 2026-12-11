import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import handler, { classifyStudentIntent, isCourseEnquiry } from '../../server/whatsapp-meta-webhook.ts'

process.env.WHATSAPP_ENABLED = 'true'

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    text: undefined,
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
    send(body) {
      this.text = body
      return this
    },
  }
}

function signature(body, secret) {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

test('distinguishes course enquiries, applicant interest, confirmation, and cancellation', () => {
  assert.equal(isCourseEnquiry('I am interested in Agentic AI'), true)
  assert.equal(classifyStudentIntent('I am interested in Agentic AI', false), 'applicant')
  assert.equal(classifyStudentIntent('Confirmed', true), 'confirmed')
  assert.equal(classifyStudentIntent('The schedule is confirmed', true), null)
  assert.equal(classifyStudentIntent("I can't join the AI course", true), 'cancelled')
  assert.equal(classifyStudentIntent('Thanks for confirming the meeting time', false), null)
})

test('verifies Meta webhook challenge with the configured verify token', async () => {
  const previous = process.env.META_WHATSAPP_VERIFY_TOKEN
  process.env.META_WHATSAPP_VERIFY_TOKEN = 'knowx_whatsapp_webhook_2026_secure'
  try {
    const response = createResponse()
    await handler({
      method: 'GET',
      url: 'https://democracy-sedative-clarify.ngrok-free.dev/api/crm/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=knowx_whatsapp_webhook_2026_secure&hub.challenge=challenge-123',
    }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.text, 'challenge-123')
  } finally {
    if (previous === undefined) delete process.env.META_WHATSAPP_VERIFY_TOKEN
    else process.env.META_WHATSAPP_VERIFY_TOKEN = previous
  }
})

test('rejects webhook requests with an invalid Meta signature', async () => {
  const previous = process.env.META_WHATSAPP_APP_SECRET
  process.env.META_WHATSAPP_APP_SECRET = 'test-app-secret'
  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=invalid' },
      rawBody: '{"object":"whatsapp_business_account","entry":[]}',
      body: { object: 'whatsapp_business_account', entry: [] },
    }, response)
    assert.equal(response.statusCode, 401)
    assert.match(response.body.error, /Invalid Meta webhook signature/)
  } finally {
    if (previous === undefined) delete process.env.META_WHATSAPP_APP_SECRET
    else process.env.META_WHATSAPP_APP_SECRET = previous
  }
})

test('stores signed Meta replies for matching leads and CRM contacts', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    META_WHATSAPP_APP_SECRET: process.env.META_WHATSAPP_APP_SECRET,
  }
  const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
  const contactId = 'c0c57f87-d4c2-48de-9ae3-fbbcc715985b'
  const secret = 'test-app-secret'
  const calls = []
  const payload = {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          metadata: { phone_number_id: '123456789012345' },
          messages: [
            { id: 'wamid.lead-reply', from: '919876543210', timestamp: '1710000000', type: 'text', text: { body: 'Please share the next steps.' } },
            { id: 'wamid.contact-reply', from: '919876543211', timestamp: '1710000010', type: 'text', text: { body: 'Thanks for your email.' } },
          ],
        },
      }],
    }],
  }
  const rawBody = JSON.stringify(payload)
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = '123456789012345'
  process.env.META_WHATSAPP_APP_SECRET = secret
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    calls.push({ url, options })
    if (url.includes('/rest/v1/student_leads?')) {
      return new Response(JSON.stringify([{ id: leadId, whatsapp_number: '+919876543210' }]))
    }
    if (url.includes('/rest/v1/contacts?')) {
      return new Response(JSON.stringify([{ id: contactId, phone: '+919876543211' }]))
    }
    if (url.includes('/rest/v1/student_lead_messages?') || url.includes('/rest/v1/messages?')) {
      return new Response(JSON.stringify([]))
    }
    if (url === 'https://example.supabase.co/rest/v1/student_lead_messages'
      || url === 'https://example.supabase.co/rest/v1/messages') {
      return new Response(null, { status: 201 })
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      headers: { 'x-hub-signature-256': signature(rawBody, secret) },
      rawBody,
      body: payload,
    }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, {
      ok: true,
      received: 2,
      ignored: 0,
      autoReplies: { sent: 0, failed: 0, skipped: 1 },
    })

    const leadInsert = calls.find(call => call.url.endsWith('/student_lead_messages'))
    const [savedLead] = JSON.parse(leadInsert.options.body)
    assert.equal(savedLead.student_lead_id, leadId)
    assert.equal(savedLead.direction, 'in')
    assert.equal(savedLead.channel, 'wa')
    assert.equal(savedLead.external_id, 'wamid.lead-reply')
    assert.equal(savedLead.body, 'Please share the next steps.')

    const contactInsert = calls.find(call => call.url.endsWith('/messages'))
    const [savedContact] = JSON.parse(contactInsert.options.body)
    assert.equal(savedContact.contact_id, contactId)
    assert.equal(savedContact.direction, 'in')
    assert.equal(savedContact.channel, 'wa')
    assert.equal(savedContact.external_id, 'wamid.contact-reply')
    assert.equal(savedContact.body, 'Thanks for your email.')
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('acknowledges but does not process WhatsApp webhooks when disabled', async () => {
  const originalEnabled = process.env.WHATSAPP_ENABLED
  process.env.WHATSAPP_ENABLED = 'false'
  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      body: { object: 'whatsapp_business_account', entry: [] },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { ok: true, disabled: true })
  } finally {
    if (originalEnabled === undefined) delete process.env.WHATSAPP_ENABLED
    else process.env.WHATSAPP_ENABLED = originalEnabled
  }
})

    test('creates an applicant lead and records explicit confirmation from WhatsApp', async () => {
      const originalFetch = globalThis.fetch
      const env = {
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
        META_WHATSAPP_APP_SECRET: process.env.META_WHATSAPP_APP_SECRET,
      }
      const contactId = 'c0c57f87-d4c2-48de-9ae3-fbbcc715985b'
      const secret = 'test-app-secret'
      const calls = []
      const payload = {
        object: 'whatsapp_business_account',
        entry: [{
          changes: [{
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789012345' },
              contacts: [{ wa_id: '919876543210', profile: { name: 'Interested Student' } }],
              messages: [
                { id: 'wamid.new-course-lead', from: '919876543210', timestamp: '1710000000', type: 'text', text: { body: 'I am interested in Agentic AI' } },
                { id: 'wamid.confirmed-course-lead', from: '919876543210', timestamp: '1710000010', type: 'text', text: { body: 'Confirmed' } },
              ],
            },
          }],
        }],
      }
      const rawBody = JSON.stringify(payload)
      process.env.SUPABASE_URL = 'https://example.supabase.co'
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
      process.env.META_WHATSAPP_PHONE_NUMBER_ID = '123456789012345'
      process.env.META_WHATSAPP_APP_SECRET = secret
      globalThis.fetch = async (input, options = {}) => {
        const url = String(input)
        calls.push({ url, options })
        if (url.includes('/rest/v1/student_leads?')) return new Response(JSON.stringify([]))
        if (url.includes('/rest/v1/contacts?') && options.method !== 'PATCH') return new Response(JSON.stringify([]))
        if (url.endsWith('/rest/v1/rpc/ingest_message')) return new Response(JSON.stringify(contactId))
        if (url.includes('/rest/v1/messages?')) return new Response(JSON.stringify([]))
        if (url === 'https://example.supabase.co/rest/v1/messages') return new Response(null, { status: 201 })
        if (url.includes(`/rest/v1/contacts?id=eq.${contactId}`)) return new Response(null, { status: 204 })
        throw new Error(`Unexpected request: ${url}`)
      }

      try {
        const response = createResponse()
        await handler({
          method: 'POST',
          headers: { 'x-hub-signature-256': signature(rawBody, secret) },
          rawBody,
          body: payload,
        }, response)
        assert.equal(response.statusCode, 200)
        assert.deepEqual(response.body, {
          ok: true,
          received: 2,
          ignored: 0,
          autoReplies: { sent: 0, failed: 0, skipped: 0 },
        })
        const ingest = calls.find(call => call.url.endsWith('/rpc/ingest_message'))
        assert.deepEqual(JSON.parse(ingest.options.body), {
          p_channel: 'wa',
          p_name: 'Interested Student',
          p_email: null,
          p_phone: '+919876543210',
          p_company: null,
          p_body: 'I am interested in Agentic AI',
          p_external_id: 'wamid.new-course-lead',
        })
        const update = calls.find(call => call.url.includes(`/contacts?id=eq.${contactId}`))
        assert.deepEqual(JSON.parse(update.options.body).tags, ['New', 'WhatsApp lead', 'Applicant', 'Confirmed student'])
        const savedConfirmation = calls.find(call => call.url === 'https://example.supabase.co/rest/v1/messages')
        assert.match(savedConfirmation.options.body, /wamid\.confirmed-course-lead/)
      } finally {
        globalThis.fetch = originalFetch
        for (const [key, value] of Object.entries(env)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }
    })

    test('removes confirmed status after a cancellation without deleting the WhatsApp lead', async () => {
      const originalFetch = globalThis.fetch
      const env = {
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
        META_WHATSAPP_APP_SECRET: process.env.META_WHATSAPP_APP_SECRET,
      }
      const contactId = 'c0c57f87-d4c2-48de-9ae3-fbbcc715985b'
      const secret = 'test-app-secret'
      const calls = []
      const payload = {
        object: 'whatsapp_business_account',
        entry: [{
          changes: [{
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789012345' },
              messages: [
                { id: 'wamid.cancel-confirmed', from: '919876543210', timestamp: '1710000000', type: 'text', text: { body: "I can't join the AI course" } },
              ],
            },
          }],
        }],
      }
      const rawBody = JSON.stringify(payload)
      process.env.SUPABASE_URL = 'https://example.supabase.co'
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
      process.env.META_WHATSAPP_PHONE_NUMBER_ID = '123456789012345'
      process.env.META_WHATSAPP_APP_SECRET = secret
      globalThis.fetch = async (input, options = {}) => {
        const url = String(input)
        calls.push({ url, options })
        if (url.includes('/rest/v1/student_leads?')) return new Response(JSON.stringify([]))
        if (url.includes('/rest/v1/contacts?') && options.method !== 'PATCH') {
          return new Response(JSON.stringify([{ id: contactId, phone: '+919876543210', tags: ['WhatsApp lead', 'Applicant', 'Confirmed student'] }]))
        }
        if (url.includes('/rest/v1/messages?')) return new Response(JSON.stringify([]))
        if (url === 'https://example.supabase.co/rest/v1/messages') return new Response(null, { status: 201 })
        if (url.includes(`/rest/v1/contacts?id=eq.${contactId}`)) return new Response(null, { status: 204 })
        throw new Error(`Unexpected request: ${url}`)
      }

      try {
        const response = createResponse()
        await handler({
          method: 'POST',
          headers: { 'x-hub-signature-256': signature(rawBody, secret) },
          rawBody,
          body: payload,
        }, response)
        assert.equal(response.statusCode, 200)
        const update = calls.find(call => call.url.includes(`/contacts?id=eq.${contactId}`))
        assert.deepEqual(JSON.parse(update.options.body).tags, ['WhatsApp lead', 'Applicant'])
        assert.ok(calls.some(call => call.url === 'https://example.supabase.co/rest/v1/messages'))
      } finally {
        globalThis.fetch = originalFetch
        for (const [key, value] of Object.entries(env)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }
    })

    test('marks a website applicant confirmed when their WhatsApp reply confirms joining', async () => {
      const originalFetch = globalThis.fetch
      const env = {
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
        META_WHATSAPP_APP_SECRET: process.env.META_WHATSAPP_APP_SECRET,
      }
      const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
      const secret = 'test-app-secret'
      const calls = []
      const payload = {
        object: 'whatsapp_business_account',
        entry: [{
          changes: [{
            field: 'messages',
            value: {
              metadata: { phone_number_id: '123456789012345' },
              messages: [
                { id: 'wamid.website-confirmed', from: '919876543210', timestamp: '1710000000', type: 'text', text: { body: 'Confirmed' } },
              ],
            },
          }],
        }],
      }
      const rawBody = JSON.stringify(payload)
      process.env.SUPABASE_URL = 'https://example.supabase.co'
      process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
      process.env.META_WHATSAPP_PHONE_NUMBER_ID = '123456789012345'
      process.env.META_WHATSAPP_APP_SECRET = secret
      globalThis.fetch = async (input, options = {}) => {
        const url = String(input)
        calls.push({ url, options })
        if (url.includes('/rest/v1/student_leads?') && options.method === 'PATCH') {
          return new Response(JSON.stringify([{ id: leadId, is_enrolled: true }]))
        }
        if (url.includes('/rest/v1/student_leads?')) {
          return new Response(JSON.stringify([{ id: leadId, whatsapp_number: '+919876543210' }]))
        }
        if (url.includes('/rest/v1/contacts?')) return new Response(JSON.stringify([]))
        if (url.includes('/rest/v1/student_lead_messages?')) return new Response(JSON.stringify([]))
        if (url === 'https://example.supabase.co/rest/v1/student_lead_messages') return new Response(null, { status: 201 })
        throw new Error(`Unexpected request: ${url}`)
      }

      try {
        const response = createResponse()
        await handler({
          method: 'POST',
          headers: { 'x-hub-signature-256': signature(rawBody, secret) },
          rawBody,
          body: payload,
        }, response)
        assert.equal(response.statusCode, 200)
        const update = calls.find(call => call.url.includes('/rest/v1/student_leads?') && call.options.method === 'PATCH')
        assert.deepEqual(JSON.parse(update.options.body), { is_enrolled: true })
        assert.equal(response.body.received, 1)
      } finally {
        globalThis.fetch = originalFetch
        for (const [key, value] of Object.entries(env)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }
    })

