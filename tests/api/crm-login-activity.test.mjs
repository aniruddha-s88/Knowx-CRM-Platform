import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/crm-login-activity.ts'

const envNames = ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'CRM_ADMIN_EMAIL']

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

function configureEnv() {
  const previous = Object.fromEntries(envNames.map(name => [name, process.env[name]]))
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.VITE_SUPABASE_ANON_KEY = 'test-anon-key'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.CRM_ADMIN_EMAIL = 'admin@example.com'
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

function request(method = 'POST') {
  return {
    method,
    socket: { remoteAddress: '203.0.113.10' },
    headers: { authorization: 'Bearer access-token' },
    body: { email: 'forged@example.com', user_id: 'forged-user-id' },
  }
}

test('requires a valid Supabase session before recording sign-ins', async () => {
  const response = createResponse()
  await handler({ method: 'POST', socket: { remoteAddress: '203.0.113.10' }, headers: {} }, response)
  assert.equal(response.statusCode, 401)
})

test('records the verified Supabase identity instead of client-supplied identity', async () => {
  const originalFetch = globalThis.fetch
  const restoreEnv = configureEnv()
  const calls = []
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input))
    calls.push({ url, options })
    if (url.pathname === '/auth/v1/user') {
      return new Response(JSON.stringify({ id: 'verified-user-id', email: 'person@example.com' }))
    }
    assert.equal(url.pathname, '/rest/v1/crm_login_events')
    assert.equal(options.method, 'POST')
    assert.deepEqual(JSON.parse(options.body), {
      user_id: 'verified-user-id',
      email: 'person@example.com',
    })
    assert.equal(options.headers.Authorization, 'Bearer test-service-key')
    return new Response(null, { status: 201 })
  }

  try {
    const response = createResponse()
    await handler(request(), response)
    assert.equal(response.statusCode, 201)
    assert.deepEqual(response.body, { recorded: true })
    assert.equal(calls.length, 2)
  } finally {
    globalThis.fetch = originalFetch
    restoreEnv()
  }
})

test('only the configured admin can view sign-in history', async () => {
  const originalFetch = globalThis.fetch
  const restoreEnv = configureEnv()
  const calls = []
  globalThis.fetch = async input => {
    const url = new URL(String(input))
    calls.push(url)
    return new Response(JSON.stringify({ id: 'member-id', email: 'member@example.com' }))
  }

  try {
    const response = createResponse()
    await handler(request('GET'), response)
    assert.equal(response.statusCode, 403)
    assert.equal(calls.length, 1)
  } finally {
    globalThis.fetch = originalFetch
    restoreEnv()
  }
})

test('returns recent sign-in history to the configured admin', async () => {
  const originalFetch = globalThis.fetch
  const restoreEnv = configureEnv()
  const event = { id: 'event-1', email: 'member@example.com', signed_in_at: '2026-12-11T08:00:00.000Z' }
  const calls = []
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input))
    calls.push({ url, options })
    if (url.pathname === '/auth/v1/user') {
      return new Response(JSON.stringify({ id: 'admin-id', email: 'ADMIN@example.com' }))
    }
    assert.equal(url.pathname, '/rest/v1/crm_login_events')
    assert.equal(url.searchParams.get('order'), 'signed_in_at.desc')
    assert.equal(url.searchParams.get('limit'), '100')
    return new Response(JSON.stringify([event]))
  }

  try {
    const response = createResponse()
    await handler(request('GET'), response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { events: [event] })
    assert.equal(calls.length, 2)
  } finally {
    globalThis.fetch = originalFetch
    restoreEnv()
  }
})
