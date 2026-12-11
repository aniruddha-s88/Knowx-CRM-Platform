import apiHandler from '../server/send-message.js'

export default function handler(req: any, res: any) {
  return apiHandler(req, res)
}
