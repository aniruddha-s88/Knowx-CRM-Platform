import apiHandler from '../server/gmail-sync.js'

export default function handler(req: any, res: any) {
  return apiHandler(req, res)
}
