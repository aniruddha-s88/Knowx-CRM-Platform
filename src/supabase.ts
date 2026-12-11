import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export const URL = String(import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
export const KEY = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim()
export const LIVE = URL.startsWith('http') && KEY.length > 20
export const sb: SupabaseClient | null = LIVE ? createClient(URL, KEY) : null

export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (sb) {
    const { data, error } = await sb.auth.getSession()
    if (error) throw error
    if (data.session?.access_token) headers.set('Authorization', `Bearer ${data.session.access_token}`)
  }
  return fetch(input, { ...init, headers })
}
