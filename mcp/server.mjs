import { createClient } from '@supabase/supabase-js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const pageSize = 1000
const maxLeads = 5000
const leadColumns = 'id,full_name,college_university,engineering_branch,duration,year_of_study,interested_domain,submitted_at'
const server = new McpServer(
  { name: 'knowx-crm', version: '1.0.0' },
  { instructions: 'Read-only tools for KnowX CRM leads, analytics, and Knowledge Base search. Do not claim to send messages or edit CRM records.' },
)

function getSupabaseClient(requireServiceRole = false) {
  const url = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/$/, '')
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '')
  const key = serviceRoleKey || String(process.env.VITE_SUPABASE_ANON_KEY || '')
  if (!url || !key) throw new Error('Supabase configuration is missing. Set VITE_SUPABASE_URL and a server-side Supabase key in apps/crm/.env.')
  if (requireServiceRole && !serviceRoleKey) throw new Error('Knowledge Base search requires SUPABASE_SERVICE_ROLE_KEY in apps/crm/.env.')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

async function loadLeads() {
  const supabase = getSupabaseClient()
  const leads = []
  for (let offset = 0; offset < maxLeads; offset += pageSize) {
    const { data, error } = await supabase
      .from('student_leads')
      .select(leadColumns)
      .order('submitted_at', { ascending: false })
      .range(offset, Math.min(offset + pageSize - 1, maxLeads - 1))
    if (error) throw new Error(`Could not load student leads: ${error.message}`)
    leads.push(...data)
    if (data.length < pageSize) return { leads, truncated: false }
  }
  return { leads, truncated: true }
}

function countBy(leads, key) {
  return leads.reduce((counts, lead) => {
    const value = lead[key] || 'Unknown'
    counts[value] = (counts[value] || 0) + 1
    return counts
  }, {})
}

function toolFailure(error) {
  const message = error instanceof Error ? error.message : 'Unexpected MCP tool error.'
  return { content: [{ type: 'text', text: message }], isError: true }
}

server.tool(
  'search_student_leads',
  'Search recent student internship applications by name, college, branch, duration, or interest. Returns no phone numbers or email addresses.',
  {
    query: z.string().trim().max(120).optional().default(''),
    limit: z.number().int().min(1).max(25).optional().default(10),
  },
  async ({ query, limit }) => {
    try {
      const { leads, truncated } = await loadLeads()
      const term = query.toLocaleLowerCase()
      const matches = term
        ? leads.filter(lead => [
          lead.full_name,
          lead.college_university,
          lead.engineering_branch,
          lead.duration,
          lead.year_of_study,
          lead.interested_domain,
        ].some(value => String(value || '').toLocaleLowerCase().includes(term)))
        : leads
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            matchedCount: matches.length,
            truncated,
            leads: matches.slice(0, limit).map(({ id, full_name, college_university, engineering_branch, duration, year_of_study, interested_domain, submitted_at }) => ({
              id,
              name: full_name,
              college: college_university,
              branch: engineering_branch,
              duration,
              yearOfStudy: year_of_study,
              interestedDomain: interested_domain,
              submittedAt: submitted_at,
            })),
          }),
        }],
      }
    } catch (error) {
      return toolFailure(error)
    }
  },
)

server.tool(
  'get_lead_analytics',
  'Summarize lead counts, recent applications, interests, study years, branches, durations, and six-month application growth.',
  {},
  async () => {
    try {
      const { leads, truncated } = await loadLeads()
      const now = new Date()
      const growth = Array.from({ length: 6 }, (_, index) => {
        const month = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1)
        const nextMonth = new Date(month.getFullYear(), month.getMonth() + 1, 1)
        return {
          month: month.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
          applications: leads.filter(lead => {
            const submitted = lead.submitted_at ? new Date(lead.submitted_at) : null
            return submitted && submitted >= month && submitted < nextMonth
          }).length,
        }
      })
      const analytics = {
        totalLeads: leads.length,
        recentLeads: leads.filter(lead => lead.submitted_at && now.getTime() - Date.parse(lead.submitted_at) < 7 * 86400000).length,
        byInterestedDomain: countBy(leads, 'interested_domain'),
        byYearOfStudy: countBy(leads, 'year_of_study'),
        byEngineeringBranch: countBy(leads, 'engineering_branch'),
        byDuration: countBy(leads, 'duration'),
        growth,
        truncated,
      }
      return { content: [{ type: 'text', text: JSON.stringify(analytics) }] }
    } catch (error) {
      return toolFailure(error)
    }
  },
)

server.tool(
  'search_knowledge_base',
  'Retrieve relevant passages from the CRM Knowledge Base for grounding an answer. Requires the Knowledge Base SQL setup and a server-side service-role key.',
  {
    query: z.string().trim().min(1).max(500),
    limit: z.number().int().min(1).max(12).optional().default(8),
  },
  async ({ query, limit }) => {
    try {
      const { data, error } = await getSupabaseClient(true)
        .rpc('search_knowledge', { search_query: query, match_count: limit })
      if (error) throw new Error(`Knowledge Base search failed: ${error.message}`)
      const passages = (data || []).map((chunk, index) => ({
        citation: index + 1,
        documentId: chunk.document_id,
        title: chunk.title,
        fileName: chunk.file_name,
        passage: chunk.chunk_index + 1,
        score: chunk.score,
        content: chunk.content,
      }))
      return { content: [{ type: 'text', text: JSON.stringify({ passages }) }] }
    } catch (error) {
      return toolFailure(error)
    }
  },
)

await server.connect(new StdioServerTransport())
