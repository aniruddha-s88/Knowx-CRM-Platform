declare const process: { env: Record<string, string | undefined> }
import { authorizeCrmRequest } from '../lib/request-auth.js'
type Lead = { year_of_study?: string; interested_domain?: string; engineering_branch?: string; duration?: string; submitted_at?: string; is_enrolled?: boolean }
const json = (res: any, body: unknown, status = 200) => { res.status(status).setHeader('Content-Type', 'application/json'); return res.json(body) }
const countBy = (leads: Lead[], key: keyof Lead) => leads.reduce<Record<string, number>>((out, lead) => { const value = String(lead[key] || 'Unknown'); out[value] = (out[value] || 0) + 1; return out }, {})
const monthName = (date: Date) => date.toLocaleDateString('en-IN', { month: 'short' })

export default async function handler(req: any, res: any) {
  const authorization = await authorizeCrmRequest(req)
  if (!authorization.authorized) return json(res, { error: authorization.error }, authorization.status)
  if (req.method === 'OPTIONS') return json(res, { ok: true })
  if (!['GET', 'POST'].includes(req.method)) return json(res, { error: 'Method not allowed.' }, 405)
  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const anonKey = String(process.env.VITE_SUPABASE_ANON_KEY || '')
  const groqKey = String(process.env.GROQ_API_KEY || process.env.Groq_API_Key || '')
  if (!base || !anonKey) return json(res, { error: 'Supabase server configuration is missing.' }, 500)
  const userToken = typeof req.headers?.authorization === 'string' ? req.headers.authorization : `Bearer ${anonKey}`
  const response = await fetch(`${base}/rest/v1/student_leads?select=year_of_study,interested_domain,engineering_branch,duration,submitted_at,is_enrolled&order=submitted_at.asc`, { headers: { apikey: anonKey, Authorization: userToken } })
  if (!response.ok) {
    const detail = await response.text()
    if (response.status === 400 && /is_enrolled|column/i.test(detail)) {
      return json(res, { error: 'Enrollment analytics require a database update. Run supabase/student-enrollment.sql in the Supabase SQL Editor, then refresh Analytics.' }, 503)
    }
    return json(res, { error: `Could not load student leads (${response.status}).` }, 502)
  }
  const leads = await response.json() as Lead[]
  const now = new Date()
  const growth = Array.from({ length: 6 }, (_, index) => { const date = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1); const next = new Date(date.getFullYear(), date.getMonth() + 1, 1); return { label: monthName(date), value: leads.filter(lead => { const submitted = lead.submitted_at ? new Date(lead.submitted_at) : null; return submitted && submitted >= date && submitted < next }).length } })
  const courses = ['IoT / Embedded', 'Full Stack', 'AI']
  const courseEnrollment = courses.map(course => {
    const applicants = leads.filter(lead => lead.interested_domain === course)
    return {
      course,
      applicants: applicants.length,
      enrolled: applicants.filter(lead => lead.is_enrolled === true).length,
    }
  })
  const metrics = { totalLeads: leads.length, recentLeads: leads.filter(lead => lead.submitted_at && Date.now() - Date.parse(lead.submitted_at) < 7 * 86400000).length, byDomain: countBy(leads, 'interested_domain'), byYear: countBy(leads, 'year_of_study'), byBranch: countBy(leads, 'engineering_branch'), byDuration: countBy(leads, 'duration'), growth, sources: { Website: leads.length }, courseEnrollment }
  const prompt = req.method === 'POST' && typeof req.body?.prompt === 'string' ? req.body.prompt.trim().slice(0, 500) : ''
  if (req.method === 'POST' && !prompt) return json(res, { error: 'Enter a question for the analytics agent.' }, 400)
  let insight = 'Ask a question to get an answer based on the latest lead data.'
  if (req.method === 'POST') {
    if (!groqKey) return json(res, { error: 'Groq API key is missing. Add Groq_API_Key to apps/crm/.env and restart the CRM dev server.' }, 503)
    let aiResponse: Response
    try {
      aiResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${groqKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'openai/gpt-oss-20b', temperature: 0.2, max_completion_tokens: 400, messages: [{ role: 'system', content: 'You are a concise CRM analytics agent for a student internship business. Use only supplied live metrics. Do not invent facts. Answer the admin question directly, using the latest metrics below. Keep under 180 words.' }, { role: 'user', content: `Admin question: ${prompt}\n\nLive metrics:\n${JSON.stringify(metrics)}` }] }) })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Network request failed.'
      return json(res, { error: `Could not reach Groq: ${message}` }, 502)
    }
    if (!aiResponse.ok) {
      let detail = `Groq returned ${aiResponse.status}.`
      try {
        const errorBody = await aiResponse.json() as { error?: { message?: string } | string }
        if (typeof errorBody.error === 'string') detail = errorBody.error
        else if (errorBody.error && typeof errorBody.error === 'object' && typeof errorBody.error.message === 'string') detail = errorBody.error.message
      } catch {
        detail = `Groq returned ${aiResponse.status}.`
      }
      return json(res, { error: `Groq request failed: ${detail}` }, 502)
    }
    const ai = await aiResponse.json() as { choices?: Array<{ message?: { content?: string } }> }
    insight = ai.choices?.[0]?.message?.content?.trim() || ''
    if (!insight) return json(res, { error: 'Groq returned an empty answer. Please try asking again.' }, 502)
  }
  return json(res, { generatedAt: new Date().toISOString(), metrics, insight })
}
