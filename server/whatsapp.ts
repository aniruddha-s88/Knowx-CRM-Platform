type FollowupTemplate = {
  phone: string
  name: string
  domain: string
  duration: string
}

function getWhatsAppConfig(env: Record<string, string>, templateName: string) {
  const accessToken = env.META_WHATSAPP_ACCESS_TOKEN || ''
  const phoneNumberId = env.META_WHATSAPP_PHONE_NUMBER_ID || ''
  const graphApiVersion = env.META_GRAPH_API_VERSION || ''
  const language = env.META_WHATSAPP_TEMPLATE_LANGUAGE || ''
  if (!accessToken || !/^\d+$/.test(phoneNumberId) || !/^v\d+\.\d+$/.test(graphApiVersion)
    || !/^[a-z0-9_]+$/.test(templateName) || !/^[a-z]{2}(?:_[A-Z]{2})?$/.test(language)) {
    throw new Error('WhatsApp template delivery is not configured. Set an approved template name, language, and Meta WhatsApp credentials.')
  }
  return { accessToken, phoneNumberId, graphApiVersion, language }
}

function normalizeRecipient(phone: string) {
  const recipient = phone.replace(/\D/g, '')
  if (recipient.length < 8 || recipient.length > 15) {
    throw new Error('The student does not have a valid international WhatsApp number.')
  }
  return recipient
}

async function sendTemplate(
  env: Record<string, string>,
  templateName: string,
  phone: string,
  parameters: string[],
) {
  const config = getWhatsAppConfig(env, templateName)
  const response = await fetch(`https://graph.facebook.com/${config.graphApiVersion}/${config.phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: normalizeRecipient(phone),
      type: 'template',
      template: {
        name: templateName,
        language: { code: config.language },
        components: [{
          type: 'body',
          parameters: parameters.map(text => ({ type: 'text', text })),
        }],
      },
    }),
  })
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'error' in result
      && result.error && typeof result.error === 'object' && 'message' in result.error
      && typeof result.error.message === 'string'
      ? result.error.message
      : `Meta returned ${response.status}.`
    throw new Error(`WhatsApp template delivery failed: ${message}`)
  }
  if (!result || typeof result !== 'object' || !('messages' in result) || !Array.isArray(result.messages)
    || !result.messages[0] || typeof result.messages[0] !== 'object'
    || !('id' in result.messages[0]) || typeof result.messages[0].id !== 'string') {
    throw new Error('Meta accepted the WhatsApp template request but returned no message ID.')
  }
  return result.messages[0].id
}

export async function sendWhatsAppFollowupTemplate(
  env: Record<string, string>,
  followup: FollowupTemplate,
  prompt: string,
) {
  const templateName = env.META_WHATSAPP_FOLLOWUP_TEMPLATE_NAME || ''
  return sendTemplate(env, templateName, followup.phone, [
    followup.name,
    followup.domain,
    followup.duration,
    prompt,
  ])
}
