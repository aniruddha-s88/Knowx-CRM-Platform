export type LoginActivityEvent = {
  id: string
  email: string
  signed_in_at: string
}

export default function LoginActivity({ events }: { events: LoginActivityEvent[] }) {
  return (
    <section className="h-full overflow-y-auto p-5 sm:p-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-6">
          <h1 className="font-display text-2xl font-bold text-slate-900">Login activity</h1>
          <p className="mt-1 text-sm text-slate-500">The latest 100 successful CRM sign-ins.</p>
        </div>
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {events.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3 font-semibold">Account</th>
                    <th className="px-5 py-3 font-semibold">Signed in</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {events.map(event => (
                    <tr key={event.id}>
                      <td className="px-5 py-4 font-medium text-slate-800">{event.email}</td>
                      <td className="px-5 py-4 text-slate-600">
                        <time dateTime={event.signed_in_at}>{new Date(event.signed_in_at).toLocaleString()}</time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-5 py-10 text-center text-sm text-slate-500">No successful sign-ins have been recorded yet.</p>
          )}
        </div>
      </div>
    </section>
  )
}
