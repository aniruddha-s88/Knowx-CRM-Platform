import assert from 'node:assert/strict'
import { test } from 'node:test'
import handler from '../../server/student-email-followups.ts'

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

test('email follow-ups endpoint requires authentication remotely and is read-only', async () => {
  const remoteResponse = createResponse()
  await handler({ method: 'GET', socket: { remoteAddress: '203.0.113.10' } }, remoteResponse)
  assert.equal(remoteResponse.statusCode, 401)

  const methodResponse = createResponse()
  await handler({ method: 'POST', socket: { remoteAddress: '127.0.0.1' } }, methodResponse)
  assert.equal(methodResponse.statusCode, 405)
})

test('email follow-ups endpoint returns AI content with lead details', async () => {
  const originalFetch = globalThis.fetch
  const original = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'

  globalThis.fetch = async input => {
    const url = String(input)
    if (url.includes('/student_lead_email_followups?')) {
      return new Response(JSON.stringify([{
        id: 'followup-1',
        student_lead_id: 'lead-1',
        step: 1,
        due_at: '2026-12-01T10:00:00.000Z',
        status: 'sent',
        attempt_count: 1,
        updated_at: '2026-12-01T10:00:05.000Z',
        sent_at: '2026-12-01T10:00:05.000Z',
        ai_subject: 'Checking in',
        ai_body: 'Would you like more information?',
        last_error: 'Previous temporary delivery error.',
      }]))
    }
    if (url.includes('/student_leads?')) {
      return new Response(JSON.stringify([{
        id: 'lead-1',
        full_name: 'Test Student',
        email_address: 'student@example.com',
        interested_domain: 'AI',
        duration: '12 Weeks',
        email_automation_mode: 'n8n',
        welcome_email_status: 'sent',
        course_email_status: 'sent',
        email_opt_out_at: null,
        submitted_at: '2026-12-01T09:00:00.000Z',
      }]))
    }
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body.followups[0].ai_subject, 'Checking in')
    assert.equal(response.body.followups[0].ai_body, 'Would you like more information?')
    assert.equal(response.body.followups[0].last_error, 'Previous temporary delivery error.')
    assert.deepEqual({
      id: response.body.followups[0].lead.id,
      full_name: response.body.followups[0].lead.full_name,
      email_address: response.body.followups[0].lead.email_address,
    }, {
      id: 'lead-1',
      full_name: 'Test Student',
      email_address: 'student@example.com',
    })
    assert.equal(response.body.leads[0].full_name, 'Test Student')
    assert.equal(response.body.leads[0].followup_count, 1)

  } finally {
    globalThis.fetch = originalFetch
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('empty queue counts eligible app-mode leads after their course email is sent', async () => {
  const originalFetch = globalThis.fetch
  const original = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }
  process.env.SUPABASE_URL = 'https://example.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'

  globalThis.fetch = async input => {
    const url = String(input)
    if (url.includes('/student_lead_email_followups?')) return new Response('[]')
    if (url.includes('/student_leads?')) return new Response(JSON.stringify([
      { id: '1', full_name: 'One', email_address: 'one@example.com', interested_domain: 'AI', duration: '12 Weeks', email_automation_mode: 'n8n', welcome_email_status: 'sent', course_email_status: 'sent', email_opt_out_at: null, submitted_at: '2026-12-01T10:00:00.000Z' },
      { id: '2', full_name: 'Two', email_address: 'two@example.com', interested_domain: 'Web', duration: '8 Weeks', email_automation_mode: 'app', welcome_email_status: 'sent', course_email_status: 'sent', email_opt_out_at: null, submitted_at: '2026-12-01T09:00:00.000Z' },
      { id: '3', full_name: 'Three', email_address: 'three@example.com', interested_domain: 'AI', duration: '12 Weeks', email_automation_mode: 'n8n', welcome_email_status: 'sent', course_email_status: 'sent', email_opt_out_at: '2026-12-01T10:00:00.000Z', submitted_at: '2026-12-01T08:00:00.000Z' },
    ]))
    throw new Error(`Unexpected request: ${url}`)
  }

  try {
    const response = createResponse()
    await handler({ method: 'GET', socket: { remoteAddress: '127.0.0.1' } }, response)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body.diagnostics, {
      totalLeads: 3,
      n8nLeads: 2,
      courseEmailSent: 3,
      optedOut: 1,
      eligibleToSchedule: 2,
    })
    assert.equal(response.body.leads.length, 3)
  } finally {
    globalThis.fetch = originalFetch
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})
