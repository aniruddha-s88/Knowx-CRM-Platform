import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler, { buildFollowupEmailPrompt, loadCourseEmailQueue, runWithConcurrency } from '../../server/student-email-automation.ts'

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

test('second follow-up requires current course duration and corrected price from the Knowledge Base', () => {
  const prompt = buildFollowupEmailPrompt(2, {
    full_name: 'Test Student',
    interested_domain: 'AI',
    duration: '12 Weeks',
  }, [{
    title: 'Current AI course fees',
    file_name: 'ai-fees.txt',
    chunk_index: 0,
    document_created_at: '2026-12-01T10:00:00.000Z',
    content: 'Corrected current fee: INR 12,000 for the 12-week AI program.',
  }])

  assert.match(prompt, /requested duration/)
  assert.match(prompt, /course fee\/cost and currency/)
  assert.match(prompt, /newer explicit correction overrides older prices/)
  assert.match(prompt, /INR 12,000/)
  assert.match(prompt, /uploaded 2026-12-01T10:00:00.000Z/)
})

test('pending welcome emails take batch slots before stale retries', async () => {
  const originalFetch = globalThis.fetch
  const pendingLead = { id: 'pending-lead' }
  const retryLead = { id: 'retry-lead' }
  const requests = []

  globalThis.fetch = async input => {
    const url = new URL(String(input))
    requests.push(url)
    if (url.searchParams.get('course_email_status') === 'eq.pending') {
      return new Response(JSON.stringify([pendingLead]))
    }
    if (url.searchParams.get('course_email_status') === 'in.(failed,sending)') {
      assert.equal(url.searchParams.get('limit'), '4')
      assert.match(url.searchParams.get('email_status_updated_at'), /^lt\./)
      return new Response(JSON.stringify([retryLead]))
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const leads = await loadCourseEmailQueue('https://example.supabase.co', 'test-key')
    assert.deepEqual(leads.map(lead => lead.id), ['pending-lead', 'retry-lead'])
    assert.equal(requests.length, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('processes a welcome batch concurrently without exceeding its worker limit', async () => {
  let active = 0
  let peak = 0
  let completed = 0
  await runWithConcurrency(Array.from({ length: 20 }, (_, index) => index), 5, async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active -= 1
    completed += 1
  })

  assert.equal(peak, 5)
  assert.equal(completed, 20)
})

test('student email automation is restricted to local n8n requests', async () => {
  const response = createResponse()
  await handler({ method: 'POST', socket: { remoteAddress: '203.0.113.10' } }, response)
  assert.equal(response.statusCode, 403)
  assert.deepEqual(response.body, { error: 'This endpoint is available only on this computer.' })
})

test('student email automation reports missing server configuration explicitly', async () => {
  const names = ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
  const original = Object.fromEntries(names.map(name => [name, process.env[name]]))
  const originalError = console.error
  console.error = () => {}
  for (const name of names) delete process.env[name]

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 502)
    assert.match(response.body.error, /SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/)
  } finally {
    for (const name of names) {
      if (original[name] === undefined) delete process.env[name]
      else process.env[name] = original[name]
    }
    console.error = originalError
  }
})

test('sends one Knowledge Base-grounded course-details welcome email with the primary Groq key', async () => {
  const originalFetch = globalThis.fetch
  const names = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'GROQ_API_KEY',
    'GROQ_API_KEY2',
    'GMAIL_CLIENT_ID',
    'GMAIL_CLIENT_SECRET',
    'GMAIL_REFRESH_TOKEN',
    'GMAIL_SENDER_EMAIL',
  ]
  const original = Object.fromEntries(names.map(name => [name, process.env[name]]))
  for (const [name, value] of Object.entries({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    GROQ_API_KEY: 'test-groq-key',
    GROQ_API_KEY2: 'test-followup-groq-key',
    GMAIL_CLIENT_ID: 'test-client-id',
    GMAIL_CLIENT_SECRET: 'test-client-secret',
    GMAIL_REFRESH_TOKEN: 'test-refresh-token',
    GMAIL_SENDER_EMAIL: 'sender@example.com',
  })) process.env[name] = value

  const requests = []
  const leadId = '9b7c8f70-6c2d-4ed1-beb9-2ab4cfae7b44'
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    requests.push({ url, options })
    if (url.includes('/rest/v1/student_leads?') && options.method === 'PATCH') {
      const prefer = options.headers?.Prefer || options.headers?.prefer || ''
      return prefer.includes('return=representation')
        ? new Response(JSON.stringify([{ id: leadId }]))
        : new Response('[]')
    }
    if (url.includes('course_email_status=in.')) return new Response('[]')
    if (url.includes('/rest/v1/student_leads?') && url.includes('course_email_status=eq.sent')) return new Response('[]')
    if (url.includes('/rest/v1/student_leads?') && url.includes('whatsapp_initial_status=eq.sent')) return new Response('[]')
    if (url.includes('/rest/v1/student_leads?')) {
      return new Response(JSON.stringify([{
        id: leadId,
        full_name: 'Test Student',
        email_address: 'student@example.com',
        interested_domain: 'AI',
        duration: '12 Weeks',
        engineering_branch: 'CSE',
        email_automation_mode: 'n8n',
        email_opt_out_at: null,
        welcome_email_status: 'pending',
        course_email_status: 'pending',
        email_status_updated_at: new Date().toISOString(),
      }]))
    }
    if (url.includes('/rest/v1/student_lead_email_followups?')) return new Response('[]')
    if (url.includes('/rest/v1/student_lead_whatsapp_followups?')) return new Response('[]')
    if (url.endsWith('/rest/v1/rpc/search_knowledge')) {
      return new Response(JSON.stringify([{
        title: 'AI Course',
        file_name: 'ai-course.pdf',
        chunk_index: 0,
        content: 'The AI course covers machine learning fundamentals.',
      }]))
    }
    if (url === 'https://api.groq.com/openai/v1/chat/completions') {
      assert.equal(options.headers.Authorization, 'Bearer test-groq-key')
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ subject: 'AI course details', body: 'The course covers machine learning fundamentals.' }) } }],
      }))
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }))
    }
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      return new Response(JSON.stringify({ id: `gmail-${requests.filter(request => request.url === url).length}` }))
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.processed, 1)
    assert.equal(response.body.followupsSent, 0)
    assert.deepEqual(response.body.errors, [])
    const sentMessages = requests.filter(request => request.url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
    const groqIndex = requests.findIndex(request => request.url === 'https://api.groq.com/openai/v1/chat/completions')
    assert.equal(sentMessages.length, 1)
    assert.ok(groqIndex >= 0)
    assert.ok(requests.indexOf(sentMessages[0]) > groqIndex)
    assert.ok(requests.some(request => request.url.endsWith('/rest/v1/rpc/search_knowledge')))
  } finally {
    globalThis.fetch = originalFetch
    for (const name of names) {
      if (original[name] === undefined) delete process.env[name]
      else process.env[name] = original[name]
    }
  }
})

test('sends scheduled follow-ups for app-mode leads using the secondary Groq key', async () => {
  const originalFetch = globalThis.fetch
  const names = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'GROQ_API_KEY',
    'GROQ_API_KEY2',
    'GMAIL_CLIENT_ID',
    'GMAIL_CLIENT_SECRET',
    'GMAIL_REFRESH_TOKEN',
    'GMAIL_SENDER_EMAIL',
    'STUDENT_EMAIL_UNSUBSCRIBE_SECRET',
  ]
  const original = Object.fromEntries(names.map(name => [name, process.env[name]]))
  for (const [name, value] of Object.entries({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    GROQ_API_KEY: 'test-primary-key',
    GROQ_API_KEY2: 'test-followup-key',
    GMAIL_CLIENT_ID: 'test-client-id',
    GMAIL_CLIENT_SECRET: 'test-client-secret',
    GMAIL_REFRESH_TOKEN: 'test-refresh-token',
    GMAIL_SENDER_EMAIL: 'sender@example.com',
    STUDENT_EMAIL_UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret',
  })) process.env[name] = value

  const followupId = 'followup-1'
  const leadId = 'lead-1'
  const requests = []
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    requests.push({ url, options })
    if (url.includes('/rest/v1/student_leads?')) {
      if (options.method === 'PATCH') return new Response('[]')
      if (url.includes('id=eq.lead-1')) return new Response(JSON.stringify([{
        id: leadId,
        full_name: 'Test Student',
        email_address: 'student@example.com',
        interested_domain: 'AI',
        duration: '12 Weeks',
        engineering_branch: 'CSE',
        email_automation_mode: 'app',
        email_opt_out_at: null,
      }]))
      return new Response('[]')
    }
    if (url.includes('/rest/v1/student_lead_email_followups?')) {
      if (options.method === 'PATCH') {
        const prefer = options.headers?.Prefer || ''
        return prefer.includes('return=representation')
          ? new Response(JSON.stringify([{ id: followupId }]))
          : new Response('[]')
      }
      assert.equal(new URL(url).searchParams.get('limit'), '5')
      return new Response(JSON.stringify([{
        id: followupId,
        student_lead_id: leadId,
        step: 1,
        due_at: new Date(Date.now() - 1000).toISOString(),
        status: 'pending',
        attempt_count: 0,
        updated_at: new Date().toISOString(),
      }]))
    }
    if (url.includes('/rest/v1/student_lead_whatsapp_followups?')) return new Response('[]')
    if (url.endsWith('/rest/v1/rpc/search_knowledge')) {
      return new Response(JSON.stringify([{
        title: 'AI Course',
        file_name: 'ai-course.pdf',
        chunk_index: 0,
        content: 'The AI course covers machine learning fundamentals.',
      }]))
    }
    if (url === 'https://api.groq.com/openai/v1/chat/completions') {
      assert.equal(options.headers.Authorization, 'Bearer test-followup-key')
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ subject: 'A quick follow-up', body: 'Would you like to discuss the course?' }) } }],
      }))
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'test-access-token' }))
    }
    if (url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send') {
      return new Response(JSON.stringify({ id: 'gmail-followup' }))
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.followupsSent, 1)
    assert.deepEqual(response.body.errors, [])
    assert.equal(requests.filter(request => request.url === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send').length, 1)
  } finally {
    globalThis.fetch = originalFetch
    for (const name of names) {
      if (original[name] === undefined) delete process.env[name]
      else process.env[name] = original[name]
    }
  }
})

test('automatically queues missing follow-ups for newly sent app-mode leads', async () => {
  const originalFetch = globalThis.fetch
  const names = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
  const original = Object.fromEntries(names.map(name => [name, process.env[name]]))
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  const leadId = 'lead-app-mode'
  const requests = []

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    requests.push({url, options})
    if (url.includes('/rest/v1/student_leads?') && url.includes('course_email_status=eq.sent')) {
      return new Response(JSON.stringify([{
        id: leadId,
        submitted_at: '2026-12-01T10:00:00.000Z',
        email_automation_mode: 'app',
      }]))
    }
    if (url.includes('/rest/v1/student_leads?')) return new Response('[]')
    if (url.includes('/rest/v1/student_lead_email_followups?')) return new Response('[]')
    if (url.includes('/rest/v1/student_lead_whatsapp_followups?')) return new Response('[]')
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({method: 'POST', socket: {remoteAddress: '127.0.0.1'}}, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.followupsSent, 0)
    const insert = requests.find(request => request.url.includes('/rest/v1/student_lead_email_followups?') && request.options.method === 'POST')
    assert.ok(insert)
    assert.match(insert.options.headers.Prefer, /resolution=ignore-duplicates/)
    const rows = JSON.parse(insert.options.body)
    assert.equal(rows.length, 3)
    assert.deepEqual(rows.map(row => row.step), [1, 2, 3])
    assert.ok(rows.every(row => row.student_lead_id === leadId))
    assert.equal(rows[0].due_at, '2026-12-04T10:00:00.000Z')
    assert.equal(Date.parse(rows[1].due_at) - Date.parse(rows[0].due_at), 2 * 24 * 60 * 60 * 1000)
    assert.equal(Date.parse(rows[2].due_at) - Date.parse(rows[1].due_at), 2 * 24 * 60 * 60 * 1000)
  } finally {
    globalThis.fetch = originalFetch
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('sends due WhatsApp follow-ups through the approved template and stores CRM history', async () => {
  const originalFetch = globalThis.fetch
  const names = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'META_WHATSAPP_ACCESS_TOKEN',
    'META_WHATSAPP_PHONE_NUMBER_ID',
    'META_GRAPH_API_VERSION',
    'META_WHATSAPP_TEMPLATE_LANGUAGE',
    'META_WHATSAPP_FOLLOWUP_TEMPLATE_NAME',
    'WHATSAPP_ENABLED',
  ]
  const original = Object.fromEntries(names.map(name => [name, process.env[name]]))
  for (const [name, value] of Object.entries({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
    META_WHATSAPP_ACCESS_TOKEN: 'test-meta-token',
    META_WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
    META_GRAPH_API_VERSION: 'v22.0',
    META_WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    META_WHATSAPP_FOLLOWUP_TEMPLATE_NAME: 'course_followup',
    WHATSAPP_ENABLED: 'true',
  })) process.env[name] = value

  const leadId = 'lead-wa-followup'
  const followupId = 'wa-followup-1'
  const requests = []
  const lead = {
    id: leadId,
    full_name: 'Test Student',
    email_address: 'student@example.com',
    interested_domain: 'AI',
    duration: '12 Weeks',
    engineering_branch: 'CSE',
    email_opt_out_at: null,
    whatsapp_number: '+919876543210',
    whatsapp_opt_in: true,
    whatsapp_opt_out_at: null,
    whatsapp_initial_status: 'sent',
  }
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    requests.push({ url, options })
    if (url.includes('/rest/v1/student_leads?')) {
      if (url.includes('whatsapp_initial_status=eq.sent')) {
        return new Response(JSON.stringify([{ id: leadId, submitted_at: '2026-12-01T10:00:00.000Z' }]))
      }
      if (url.includes(`id=eq.${leadId}`)) return new Response(JSON.stringify([lead]))
      return new Response('[]')
    }
    if (url.includes('/rest/v1/student_lead_email_followups?')) return new Response('[]')
    if (url.includes('/rest/v1/student_lead_whatsapp_followups?')) {
      const requestUrl = new URL(url)
      if (options.method === 'POST') {
        const rows = JSON.parse(options.body)
        assert.deepEqual(rows.map(row => row.due_at), [
          '2026-12-04T10:00:00.000Z',
          '2026-12-06T10:00:00.000Z',
          '2026-12-08T10:00:00.000Z',
        ])
        return new Response(null, { status: 201 })
      }
      if (options.method === 'PATCH') {
        const prefer = options.headers?.Prefer || ''
        return prefer.includes('return=representation')
          ? new Response(JSON.stringify([{ id: followupId }]))
          : new Response('[]')
      }
      if (requestUrl.searchParams.has('due_at')) {
        return new Response(JSON.stringify([{
          id: followupId,
          student_lead_id: leadId,
          step: 1,
          due_at: '2026-12-04T10:00:00.000Z',
          status: 'pending',
          attempt_count: 0,
          updated_at: new Date().toISOString(),
        }]))
      }
      return new Response('[]')
    }
    if (url === 'https://graph.facebook.com/v22.0/123456789012345/messages') {
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.followup' }] }))
    }
    if (url === 'https://example.supabase.co/rest/v1/student_lead_messages') return new Response(null, { status: 201 })
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.whatsappFollowupsSent, 1)
    const metaRequest = requests.find(request => request.url === 'https://graph.facebook.com/v22.0/123456789012345/messages')
    const metaBody = JSON.parse(metaRequest.options.body)
    assert.equal(metaBody.template.name, 'course_followup')
    assert.deepEqual(metaBody.template.components[0].parameters.map(parameter => parameter.text), [
      'Test Student',
      'AI',
      '12 Weeks',
      'Do you have any questions about the course?',
    ])
    const savedMessage = requests.find(request => request.url.endsWith('/student_lead_messages'))
    assert.match(JSON.parse(savedMessage.options.body).body, /12 Weeks AI internship/)
    assert.equal(JSON.parse(savedMessage.options.body).external_id, 'wamid.followup')
  } finally {
    globalThis.fetch = originalFetch
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('records the reason when a follow-up cannot be drafted', async () => {
  const originalFetch = globalThis.fetch
  const original = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
  const followupId = 'followup-1'
  const leadId = 'lead-1'
  let failureUpdate

  globalThis.fetch = async (input, options = {}) => {
    const url = String(input)
    if (url.includes('/rest/v1/student_leads?')) {
      if (options.method === 'PATCH') return new Response('[]')
      if (url.includes('id=eq.lead-1')) {
        return new Response(JSON.stringify([{
          id: leadId,
          full_name: 'Test Student',
          email_address: 'student@example.com',
          interested_domain: 'AI',
          duration: '12 Weeks',
          engineering_branch: 'CSE',
          email_opt_out_at: null,
        }]))
      }
      return new Response('[]')
    }
    if (url.includes('/rest/v1/student_lead_email_followups?')) {
      if (options.method === 'PATCH') {
        const body = JSON.parse(options.body)
        const prefer = options.headers?.Prefer || ''
        if (prefer.includes('return=representation')) return new Response(JSON.stringify([{ id: followupId }]))
        failureUpdate = body
        return new Response('[]')
      }
      return new Response(JSON.stringify([{
        id: followupId,
        student_lead_id: leadId,
        step: 1,
        due_at: new Date(Date.now() - 1000).toISOString(),
        status: 'pending',
        attempt_count: 0,
        updated_at: new Date().toISOString(),
      }]))
    }
    if (url.includes('/rest/v1/student_lead_whatsapp_followups?')) return new Response('[]')
    if (url.endsWith('/rest/v1/rpc/search_knowledge')) return new Response('[]')
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.followupsSent, 0)
    assert.match(failureUpdate.last_error, /No Knowledge Base passages found/)
    assert.equal(failureUpdate.status, 'failed')
  } finally {
    globalThis.fetch = originalFetch
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})
