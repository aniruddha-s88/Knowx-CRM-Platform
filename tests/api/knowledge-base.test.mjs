import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/knowledge-base.ts'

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

test('explains how to fix a missing document upload function', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  globalThis.fetch = async () => new Response(JSON.stringify({
    message: 'Could not find the function public.ingest_knowledge_document(p_chunks, p_file_name, p_mime_type, p_size_bytes, p_title) in the schema cache',
  }), { status: 404 })

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: {
        action: 'upload',
        fileName: 'guide.txt',
        mimeType: 'text/plain',
        sizeBytes: 12,
        text: 'Upload regression test.',
      },
    }, response)
    assert.equal(response.statusCode, 502)
    assert.match(response.body.error, /Run supabase\/knowledge-base\.sql/)
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('retries a summary question without its leading instruction words', async () => {
  const originalFetch = globalThis.fetch
  const env = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    GROQ_API_KEY: process.env.GROQ_API_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  process.env.GROQ_API_KEY = 'test-groq-key'
  const searchQueries = []
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith('/rpc/search_knowledge')) {
      const { search_query: searchQuery } = JSON.parse(options.body)
      searchQueries.push(searchQuery)
      const passages = searchQuery === 'course ai'
        ? [{
            document_id: 'doc-1',
            title: 'AI Course',
            file_name: 'ai-course.pdf',
            chunk_index: 0,
            content: 'The AI course covers machine learning and language models.',
            score: 0.1,
          }]
        : []
      return new Response(JSON.stringify(passages), { status: 200 })
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'The course covers machine learning and language models. [1]' } }],
    }), { status: 200 })
  }

  try {
    const response = createResponse()
    await handler({
      method: 'POST',
      socket: { remoteAddress: '127.0.0.1' },
      body: { action: 'ask', question: 'summarise the course ai' },
    }, response)
    assert.deepEqual(searchQueries, ['summarise the course ai', 'course ai'])
    assert.match(response.body.answer, /machine learning/)
    assert.equal(response.body.sources[0].fileName, 'ai-course.pdf')
  } finally {
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
