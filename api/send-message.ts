import apiHandler from '../server/send-message.ts'

export default function handler(req: any, res: any) {
  return apiHandler(req, res)
}
