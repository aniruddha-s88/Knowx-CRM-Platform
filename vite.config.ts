import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import analyticsHandler from './server/analytics'
import crmLeadsHandler from './server/crm-leads'
import crmLeadEnrollmentHandler from './server/crm-lead-enrollment'
import gmailSyncHandler from './server/gmail-sync'
import crmInboxReadHandler from './server/crm-inbox-read'
import crmLoginActivityHandler from './server/crm-login-activity'
import followUpDraftHandler from './server/follow-up-draft'
import knowledgeBaseHandler from './server/knowledge-base'
import sendMessageHandler from './server/send-message'
import studentEmailAutomationHandler from './server/student-email-automation'
import studentEmailFollowupsHandler from './server/student-email-followups'
import whatsappMetaWebhookHandler from './server/whatsapp-meta-webhook'

function apiMiddleware(includeLocalCrmLeads = false) {
  return async (req: any, res: any, next: any) => {
    const requestPath = String(req.url || '').split('?')[0]
    const handler = requestPath === '/api/analytics'
      ? analyticsHandler
      : requestPath === '/api/follow-up/draft'
        ? followUpDraftHandler
      : requestPath === '/api/knowledge-base'
        ? knowledgeBaseHandler
        : includeLocalCrmLeads && requestPath === '/api/crm/leads'
          ? crmLeadsHandler
          : includeLocalCrmLeads && requestPath === '/api/crm/leads/enrollment'
            ? crmLeadEnrollmentHandler
            : includeLocalCrmLeads && requestPath === '/api/crm/gmail/sync'
              ? gmailSyncHandler
            : includeLocalCrmLeads && requestPath === '/api/crm/whatsapp/webhook'
              ? whatsappMetaWebhookHandler
            : includeLocalCrmLeads && requestPath === '/api/crm/inbox/mark-read'
              ? crmInboxReadHandler
            : includeLocalCrmLeads && requestPath === '/api/crm/login-activity'
              ? crmLoginActivityHandler
          : includeLocalCrmLeads && requestPath === '/api/crm/student-email-automation'
            ? studentEmailAutomationHandler
          : includeLocalCrmLeads && requestPath === '/api/crm/student-email-followups'
            ? studentEmailFollowupsHandler
          : includeLocalCrmLeads && (requestPath === '/api/crm/send-message' || requestPath === '/api/crm/whatsapp/send')
            ? sendMessageHandler
          : null
    if (!handler || !['GET', 'POST', 'OPTIONS'].includes(req.method)) return next()

    if (req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const rawBody = Buffer.concat(chunks).toString('utf8')
      req.rawBody = rawBody
      try {
        req.body = JSON.parse(rawBody || '{}')
      } catch {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ error: 'Request body must be valid JSON.' }))
        return
      }
    }

    const output = {
      status: (code: number) => { res.statusCode = code; return output },
      setHeader: (name: string, value: string) => { res.setHeader(name, value); return output },
      json: (body: unknown) => { res.end(JSON.stringify(body)); return output },
      send: (body: string) => { res.end(body); return output },
    }
    try {
      await handler(req, output)
    } catch (error) {
      console.error('CRM API error:', error)
      output.status(500).json({ error: error instanceof Error ? error.message : 'CRM API failed.' })
    }
  }
}

export default defineConfig(({ mode }) => {
  Object.assign(process.env, loadEnv(mode, process.cwd(), ''))
  return {
    base: './',
    plugins: [react(), {
      name: 'crm-api',
      configureServer(server) {
        server.middlewares.use(apiMiddleware(true))
      },
      configurePreviewServer(server) {
        server.middlewares.use(apiMiddleware())
      },
    }],
  }
})
