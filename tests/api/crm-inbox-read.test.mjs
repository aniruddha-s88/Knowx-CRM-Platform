import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/crm-inbox-read.ts'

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

test('clears persistent student-lead unread count', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  const id = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
  let request
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  globalThis.fetch = async (input, options = {}) => {
    request = { url: String(input), options }
    return new Response(JSON.stringify([{ id }]))
  }
  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { type: 'student_lead', id },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { ok: true })
    assert.match(request.url, /student_leads\?id=eq\./)
    assert.deepEqual(JSON.parse(request.options.body), { unread_count: 0 })
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('requires a signed-in session for remote read-state changes', async () => {
  const response = createResponse()
  await handler({
    method: 'POST',
    socket: { remoteAddress: '203.0.113.10' },
    body: { type: 'student_lead', id: '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44' },
  }, response)
  assert.equal(response.statusCode, 401)
})

test('explains how to fix a missing unread-count column', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  globalThis.fetch = async () => new Response(JSON.stringify({
    message: "Could not find the 'unread_count' column of 'student_leads' in the schema cache",
  }), { status: 400 })
  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { type: 'student_lead', id: '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44' },
    }, response)
    assert.equal(response.statusCode, 503)
    assert.match(response.body.error, /Run supabase\/crm-inbox\.sql/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
