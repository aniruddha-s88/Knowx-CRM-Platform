import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/crm-leads.ts'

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

test('keeps student leads visible when the conversation table is missing', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  const lead = {
    id: '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44',
    full_name: 'Test Student',
    email_address: 'student@example.com',
    college_university: 'Test University',
    whatsapp_number: '+919876543210',
    engineering_branch: 'Computer Science',
    duration: '3 months',
    submitted_at: '2026-11-24T08:00:00.000Z',
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  globalThis.fetch = async input => {
    const url = String(input)
    if (url.includes('/rest/v1/student_leads?')) {
      return new Response(JSON.stringify([lead]))
    }
    if (url.includes('/rest/v1/student_lead_messages?')) {
      return new Response(JSON.stringify({
        code: 'PGRST205',
        message: "Could not find the table 'public.student_lead_messages' in the schema cache",
      }), { status: 404 })
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.leads.length, 1)
    assert.equal(response.body.leads[0].id, lead.id)
    assert.deepEqual(response.body.leads[0].messages, [])
    assert.match(response.body.warning, /student-lead-messages\.sql/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
