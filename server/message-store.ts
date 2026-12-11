type MessageTable = 'student_lead_messages' | 'messages'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

async function responseJson(response: Response) {
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = isRecord(body) && typeof body.message === 'string'
      ? body.message
      : `Supabase returned ${response.status}.`
    throw new Error(`Supabase request failed (${response.status}): ${detail}`)
  }
  return body
}

export async function insertNewMessages(
  base: string,
  serviceKey: string,
  table: MessageTable,
  rows: Record<string, string>[],
) {
  if (!rows.length) return 0

  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` }
  const ids = rows.map(row => row.external_id)
  const existingParams = new URLSearchParams({
    select: 'external_id',
    channel: `eq.${rows[0].channel}`,
    external_id: `in.(${ids.join(',')})`,
  })
  const existingResponse = await fetch(`${base}/rest/v1/${table}?${existingParams}`, { headers })
  const existingRows: unknown = await responseJson(existingResponse)
  if (!Array.isArray(existingRows)) throw new Error('Supabase returned an unexpected message lookup result.')

  const existingIds = new Set<string>()
  for (const value of existingRows) {
    if (isRecord(value) && typeof value.external_id === 'string') existingIds.add(value.external_id)
  }
  const newRows = rows.filter(row => !existingIds.has(row.external_id))
  if (!newRows.length) return 0

  const insertResponse = await fetch(`${base}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=minimal',
    },
    body: JSON.stringify(newRows),
  })
  await responseJson(insertResponse)
  return newRows.length
}
