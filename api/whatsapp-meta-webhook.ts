import apiHandler, { config as handlerConfig } from '../server/whatsapp-meta-webhook.ts'

export const config = handlerConfig

export default function handler(req: any, res: any) {
  return apiHandler(req, res)
}
