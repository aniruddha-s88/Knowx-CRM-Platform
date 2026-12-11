import assert from 'node:assert/strict'
import { test } from 'node:test'
import { processStudentInboundMessages } from '../../server/student-auto-reply.ts'

test('answers an inbound student WhatsApp question once using the documented fallback', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    WHATSAPP_ENABLED: process.env.WHATSAPP_ENABLED,
    META_WHATSAPP_ACCESS_TOKEN: process.env.META_WHATSAPP_ACCESS_TOKEN,
    META_WHATSAPP_PHONE_NUMBER_ID: process.env.META_WHATSAPP_PHONE_NUMBER_ID,
    META_GRAPH_API_VERSION: process.env.META_GRAPH_API_VERSION,
  }
  const calls = []
  let jobStatus = 'pending'
  let jobInsertCount = 0
  process.env.GROQ_API_KEY = 'test-groq-key'
  process.env.WHATSAPP_ENABLED = 'true'
  process.env.META_WHATSAPP_ACCESS_TOKEN = 'test-meta-token'
  process.env.META_WHATSAPP_PHONE_NUMBER_ID = '123456789012345'
  process.env.META_GRAPH_API_VERSION = 'v22.0'
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    calls.push({ url, options })
    if (url.includes('/rest/v1/student_lead_messages?')) {
      return new Response(JSON.stringify([{
        id: 'student-message-row-id',
        student_lead_id: '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44',
        channel: 'wa',
        subject: null,
        body: 'Can you share the next steps?',
        external_id: 'wamid.inbound',
      }]))
    }
    if (url.startsWith('https://example.supabase.co/rest/v1/student_auto_reply_jobs?on_conflict=')) {
      assert.equal(new URL(url).searchParams.get('on_conflict'), 'student_lead_message_id')
      jobInsertCount++
      return new Response(null, { status: jobInsertCount === 1 ? 201 : 204 })
    }
    if (url.includes('/rest/v1/student_auto_reply_jobs?select=')) {
      return new Response(JSON.stringify([{ id: 'reply-job-id', status: jobStatus }]))
    }
    if (url.includes('/rest/v1/student_auto_reply_jobs?id=')) {
      const values = JSON.parse(options.body)
      if (values.status === 'processing') {
        jobStatus = 'processing'
        return new Response(JSON.stringify([{ id: 'reply-job-id' }]))
      }
      jobStatus = values.status
      return new Response(null, { status: 204 })
    }
    if (url.includes('/rest/v1/student_leads?')) {
      return new Response(JSON.stringify([{
        full_name: 'Student',
        interested_domain: 'AI',
        duration: '12 Weeks',
        email_address: 'student@example.com',
        whatsapp_number: '+919876543210',
        whatsapp_opt_out_at: null,
      }]))
    }
    if (url.includes('/rest/v1/rpc/search_knowledge')) {
      assert.match(JSON.parse(options.body).search_query, /12 Weeks/)
      return new Response(JSON.stringify([]))
    }
    if (url === 'https://graph.facebook.com/v22.0/123456789012345/messages') {
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.reply' }] }))
    }
    if (url === 'https://example.supabase.co/rest/v1/student_lead_messages') {
      return new Response(null, { status: 201 })
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const inbound = [{ direction: 'in', channel: 'wa', external_id: 'wamid.inbound' }]
    assert.deepEqual(
      await processStudentInboundMessages('https://example.supabase.co', 'test-service-key', inbound),
      { sent: 1, failed: 0, skipped: 0 },
    )
    assert.deepEqual(
      await processStudentInboundMessages('https://example.supabase.co', 'test-service-key', inbound),
      { sent: 0, failed: 0, skipped: 1 },
    )
    const [whatsAppCall] = calls.filter(call => call.url === 'https://graph.facebook.com/v22.0/123456789012345/messages')
    assert.ok(whatsAppCall)
    assert.equal(JSON.parse(whatsAppCall.options.body).type, 'text')
    const savedReply = calls.find(call => call.url === 'https://example.supabase.co/rest/v1/student_lead_messages'
      && call.options.method === 'POST')
    assert.equal(JSON.parse(savedReply.options.body).direction, 'out')
    assert.equal(JSON.parse(savedReply.options.body).channel, 'wa')
    assert.match(JSON.parse(savedReply.options.body).body, /counsellor will follow up/)
    assert.equal(jobStatus, 'sent')
    assert.equal(calls.filter(call => call.url === 'https://graph.facebook.com/v22.0/123456789012345/messages').length, 1)
    assert.equal(jobInsertCount, 2)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
