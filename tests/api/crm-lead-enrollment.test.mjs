import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/crm-lead-enrollment.ts'

const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'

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

test('requires a signed-in session for remote enrollment updates', async () => {
  const response = createResponse()
  await handler({ method: 'POST', socket: { remoteAddress: '203.0.113.10' }, body: { leadId, isEnrolled: true } }, response)
  assert.equal(response.statusCode, 401)
})

test('validates lead ID and enrollment value before contacting Supabase', async () => {
  const response = createResponse()
  await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' }, body: { leadId: 'invalid', isEnrolled: true } }, response)
  assert.equal(response.statusCode, 400)
  assert.match(response.body.error, /valid student lead ID/)
})

test('updates and confirms a lead enrollment flag using the service role', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), new RegExp(`/student_leads\\?id=eq\\.${leadId}`))
    assert.equal(init.method, 'PATCH')
    assert.equal(init.headers.Authorization, 'Bearer test-service-key')
    assert.deepEqual(JSON.parse(init.body), { is_enrolled: true })
    return new Response(JSON.stringify([{ id: leadId, is_enrolled: true }]))
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' }, body: { leadId, isEnrolled: true } }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { leadId, isEnrolled: true })
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('explains how to install the enrollment column', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  globalThis.fetch = async () => new Response(JSON.stringify({
    code: 'PGRST204',
    message: "Could not find the 'is_enrolled' column of 'student_leads' in the schema cache",
  }), { status: 400 })

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' }, body: { leadId, isEnrolled: true } }, response)
    assert.equal(response.statusCode, 503)
    assert.match(response.body.error, /student-enrollment\.sql/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
