import apiHandler from '../server/gmail-sync.ts'

export default function handler(req: any, res: any) {
  return apiHandler(req, res)
}
