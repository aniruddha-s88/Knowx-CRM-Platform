import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/analytics.ts'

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

test('analytics counts applicants and manually enrolled students by course', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.VITE_SUPABASE_URL = ''
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key'
  globalThis.fetch = async input => {
    assert.match(String(input), /is_enrolled/)
    return new Response(JSON.stringify([
      { interested_domain: 'AI', is_enrolled: true },
      { interested_domain: 'AI', is_enrolled: false },
      { interested_domain: 'Full Stack', is_enrolled: true },
      { interested_domain: 'IoT / Embedded', is_enrolled: false },
    ]))
  }

  try {
    const response = createResponse()
    await handler({ method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body.metrics.courseEnrollment, [
      { course: 'IoT / Embedded', applicants: 1, enrolled: 0 },
      { course: 'Full Stack', applicants: 1, enrolled: 1 },
      { course: 'AI', applicants: 2, enrolled: 1 },
    ])
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('analytics explains how to add the enrollment tracking column', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
    VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.VITE_SUPABASE_URL = ''
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key'
  globalThis.fetch = async () => new Response('column is_enrolled does not exist', { status: 400 })

  try {
    const response = createResponse()
    await handler({ method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, response)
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
