import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/follow-up-draft.ts'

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

test('generates a draft from the supplied lead context', async () => {
  const originalFetch = globalThis.fetch
  const originalApiKey = process.env.GROQ_API_KEY
  const originalApiKey2 = process.env.GROQ_API_KEY2
  let prompt
  process.env.GROQ_API_KEY = 'test-key'
  process.env.GROQ_API_KEY2 = 'test-secondary-key'
  globalThis.fetch = async (_url, options) => {
    prompt = JSON.parse(options.body)
    assert.equal(options.headers.Authorization, 'Bearer test-secondary-key')
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ message: 'Thanks for applying!', subject: '' }) } }],
    }), { status: 200 })
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { channel: 'wa', lead: { name: 'Student' }, conversation: [] },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { message: 'Thanks for applying!', subject: '' })
    assert.match(prompt.messages[0].content, /Student/)
    assert.equal(prompt.response_format.type, 'json_schema')
    assert.equal(prompt.response_format.json_schema.strict, true)
    assert.deepEqual(prompt.response_format.json_schema.schema.required, ['message', 'subject'])
    assert.equal(prompt.reasoning_effort, 'low')
    assert.equal(prompt.max_completion_tokens, 1200)
  } finally {
    globalThis.fetch = originalFetch
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = originalApiKey
    if (originalApiKey2 === undefined) delete process.env.GROQ_API_KEY2
    else process.env.GROQ_API_KEY2 = originalApiKey2
  }
})

test('retries once when Groq rejects generated JSON', async () => {
  const originalFetch = globalThis.fetch
  const originalApiKey = process.env.GROQ_API_KEY
  const originalApiKey2 = process.env.GROQ_API_KEY2
  const requests = []
  process.env.GROQ_API_KEY = 'test-key'
  process.env.GROQ_API_KEY2 = 'test-secondary-key'
  globalThis.fetch = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    assert.equal(options.headers.Authorization, 'Bearer test-secondary-key')
    if (requests.length === 1) {
      return new Response(JSON.stringify({
        error: { message: 'Failed to validate JSON. Please adjust your prompt.' },
      }), { status: 400 })
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ message: 'Thanks for applying!', subject: '' }) } }],
    }), { status: 200 })
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { channel: 'wa', lead: { name: 'Student' }, conversation: [] },
    }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body, { message: 'Thanks for applying!', subject: '' })
    assert.equal(requests.length, 2)
    assert.equal(requests[1].temperature, 0)
    assert.equal(requests[1].max_completion_tokens, 1600)
  } finally {
    globalThis.fetch = originalFetch
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = originalApiKey
    if (originalApiKey2 === undefined) delete process.env.GROQ_API_KEY2
    else process.env.GROQ_API_KEY2 = originalApiKey2
  }
})

test('requires the dedicated follow-up Groq key', async () => {
  const originalFetch = globalThis.fetch
  const originalApiKey = process.env.GROQ_API_KEY
  const originalApiKey2 = process.env.GROQ_API_KEY2
  let called = false
  process.env.GROQ_API_KEY = 'primary-key'
  delete process.env.GROQ_API_KEY2
  globalThis.fetch = async () => {
    called = true
    throw new Error('Fetch must not be called.')
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { channel: 'wa', lead: { name: 'Student' }, conversation: [] },
    }, response)
    assert.equal(response.statusCode, 503)
    assert.match(response.body.error, /GROQ_API_KEY2/)
    assert.equal(called, false)
  } finally {
    globalThis.fetch = originalFetch
    if (originalApiKey === undefined) delete process.env.GROQ_API_KEY
    else process.env.GROQ_API_KEY = originalApiKey
    if (originalApiKey2 === undefined) delete process.env.GROQ_API_KEY2
    else process.env.GROQ_API_KEY2 = originalApiKey2
  }
})

test('requires a signed-in session for remote draft requests without calling Groq', async () => {
  const originalFetch = globalThis.fetch
  let called = false
  globalThis.fetch = async () => {
    called = true
    throw new Error('Fetch must not be called.')
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '203.0.113.10' }, body: {} }, response)
    assert.equal(response.statusCode, 401)
    assert.equal(called, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})
