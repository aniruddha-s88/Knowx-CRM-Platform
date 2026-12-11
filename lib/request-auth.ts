declare const process: { env: Record<string, string | undefined> }

type AuthorizationResult =
  | { authorized: true }
  | { authorized: false; status: number; error: string }

export type AuthenticatedCrmUser = { id: string; email: string }

export type CrmUserAuthenticationResult =
  | { authorized: true; user: AuthenticatedCrmUser }
  | { authorized: false; status: number; error: string }

export function isLocalRequest(req: any) {
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') return false
  const address = req.socket?.remoteAddress
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

export async function authenticateCrmUser(req: any): Promise<CrmUserAuthenticationResult> {
  const authorization = req.headers?.authorization
  const token = typeof authorization === 'string'
    ? /^Bearer\s+([^\s]+)$/i.exec(authorization)?.[1]
    : undefined
  if (!token) return { authorized: false, status: 401, error: 'A signed-in CRM session is required.' }

  const base = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '')
    .trim().replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '')
  const anonKey = String(process.env.VITE_SUPABASE_ANON_KEY || '')
  if (!/^https:\/\/[^/]+\.supabase\.co$/.test(base) || !anonKey) {
    return { authorized: false, status: 503, error: 'Supabase authentication is not configured for this CRM deployment.' }
  }

  let response: Response
  try {
    response = await fetch(`${base}/auth/v1/user`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
      cache: 'no-store',
    })
  } catch {
    return { authorized: false, status: 502, error: 'Could not verify the CRM session with Supabase.' }
  }
  if (response.status === 401 || response.status === 403) {
    return { authorized: false, status: 401, error: 'The CRM session is invalid or expired. Sign in again.' }
  }
  if (!response.ok) {
    return { authorized: false, status: 502, error: `Supabase session verification failed (${response.status}).` }
  }

  const user: unknown = await response.json().catch(() => null)
  if (typeof user !== 'object' || user === null || !('id' in user) || typeof user.id !== 'string') {
    return { authorized: false, status: 401, error: 'Supabase returned an invalid CRM session.' }
  }
  return {
    authorized: true,
    user: {
      id: user.id,
      email: 'email' in user && typeof user.email === 'string' ? user.email : '',
    },
  }
}

export async function authorizeCrmRequest(req: any): Promise<AuthorizationResult> {
  if (isLocalRequest(req)) return { authorized: true }
  const authentication = await authenticateCrmUser(req)
  if (!authentication.authorized) {
    return { authorized: false, status: authentication.status, error: authentication.error }
  }
  return { authorized: true }
}
