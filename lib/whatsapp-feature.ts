declare const process: { env: Record<string, string | undefined> }

export function isWhatsAppEnabled() {
  return process.env.WHATSAPP_ENABLED === 'true'
}
