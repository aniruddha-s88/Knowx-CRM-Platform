import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authorizeCrmRequest } from '../../lib/request-auth.ts'

const originalEnv = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  VITE_SUPABASE_URL: process.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: process.env.VITE_SUPABASE_ANON_KEY,
  VERCEL: process.env.VERCEL,
}

function restoreEnv() {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

test('allows local CRM requests without a Supabase session', async () => {
  const result = await authorizeCrmRequest({ socket: { remoteAddress: '127.0.0.1' } })
  assert.deepEqual(result, { authorized: true })
})

test('requires a Supabase session for loopback requests on Vercel', async () => {
  process.env.VERCEL = '1'
  try {
    const result = await authorizeCrmRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: {} })
    assert.deepEqual(result, {
      authorized: false,
      status: 401,
      error: 'A signed-in CRM session is required.',
    })
  } finally {
    restoreEnv()
  }
})

test('requires a bearer session for remote CRM requests', async () => {
  const result = await authorizeCrmRequest({ socket: { remoteAddress: '203.0.113.10' }, headers: {} })
  assert.deepEqual(result, {
    authorized: false,
    status: 401,
    error: 'A signed-in CRM session is required.',
  })
})

test('verifies remote CRM sessions with Supabase Auth', async () => {
  const originalFetch = globalThis.fetch
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.VITE_SUPABASE_ANON_KEY = 'public-anon-key'
  let request
  globalThis.fetch = async (input, options) => {
    request = { url: String(input), options }
    return new Response(JSON.stringify({ id: 'user-id' }))
  }
  try {
    const result = await authorizeCrmRequest({
      socket: { remoteAddress: '203.0.113.10' },
      headers: { authorization: 'Bearer access-token' },
    })
    assert.deepEqual(result, { authorized: true })
    assert.equal(request.url, 'https://example.supabase.co/auth/v1/user')
    assert.equal(request.options.headers.Authorization, 'Bearer access-token')
    assert.equal(request.options.headers.apikey, 'public-anon-key')
  } finally {
    globalThis.fetch = originalFetch
    restoreEnv()
  }
})

test('rejects invalid Supabase sessions', async () => {
  const originalFetch = globalThis.fetch
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.VITE_SUPABASE_ANON_KEY = 'public-anon-key'
  globalThis.fetch = async () => new Response('{}', { status: 401 })
  try {
    const result = await authorizeCrmRequest({
      socket: { remoteAddress: '203.0.113.10' },
      headers: { authorization: 'Bearer expired-token' },
    })
    assert.equal(result.authorized, false)
    if (!result.authorized) assert.equal(result.status, 401)
  } finally {
    globalThis.fetch = originalFetch
    restoreEnv()
  }
})
