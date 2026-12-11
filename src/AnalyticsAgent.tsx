import { useEffect, useState } from 'react'
import { apiFetch } from './supabase'

type Metrics = {
  totalLeads: number
  recentLeads: number
  byDomain: Record<string, number>
  byYear: Record<string, number>
  byBranch: Record<string, number>
  byDuration: Record<string, number>
  growth: { label: string; value: number }[]
  sources: Record<string, number>
  courseEnrollment: { course: string; applicants: number; enrolled: number }[]
}
type Result = { generatedAt: string; metrics: Metrics; insight: string }
const entries = (data: Record<string, number>) => Object.entries(data).sort((a, b) => b[1] - a[1])
const pct = (n: number, total: number) => total ? Math.round(n / total * 100) : 0
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const chartColors = ['#9d8cff', '#42d3b3', '#f7be61', '#f0789c', '#66b6ff', '#d090ff']

function isResult(value: unknown): value is Result {
  if (!isRecord(value) || !isRecord(value.metrics)) return false
  const metrics = value.metrics
  return typeof value.generatedAt === 'string'
    && typeof value.insight === 'string'
    && typeof metrics.totalLeads === 'number'
    && typeof metrics.recentLeads === 'number'
    && isRecord(metrics.byDomain)
    && isRecord(metrics.byYear)
    && isRecord(metrics.byBranch)
    && isRecord(metrics.byDuration)
    && Array.isArray(metrics.growth)
    && isRecord(metrics.sources)
    && Array.isArray(metrics.courseEnrollment)
    && metrics.courseEnrollment.every(course => isRecord(course)
      && typeof course.course === 'string'
      && typeof course.applicants === 'number'
      && typeof course.enrolled === 'number')
}

function GrowthChart({ points }: { points: Metrics['growth'] }) {
  const max = Math.max(...points.map(point => point.value), 1)
  const width = 760
  const height = 250
  const padX = 48
  const padTop = 18
  const padBottom = 34
  const plotWidth = width - padX * 2
  const plotHeight = height - padTop - padBottom
  const slotWidth = plotWidth / Math.max(points.length, 1)
  const barWidth = Math.min(54, slotWidth * 0.58)

  return <svg viewBox={`0 0 ${width} ${height}`} className="mt-4 h-56 w-full" role="img" aria-label="Bar chart showing monthly lead applications over the last six months">
    {[0, 0.5, 1].map(fraction => {
      const gridY = padTop + fraction * plotHeight
      return <g key={fraction}>
        <path d={`M${padX} ${gridY}H${width - padX}`} stroke="#232b4a" strokeDasharray="4 6" />
        <text x={padX - 10} y={gridY + 4} textAnchor="end" fill="#8b94b9" fontSize="11">{Math.round(max * (1 - fraction))}</text>
      </g>
    })}
    {points.map((point, index) => <g key={`${point.label}-${index}`}>
      {(() => {
        const x = padX + index * slotWidth + (slotWidth - barWidth) / 2
        const barHeight = (point.value / max) * plotHeight
        const y = padTop + plotHeight - barHeight
        return <>
          <rect x={x} y={y} width={barWidth} height={Math.max(barHeight, point.value ? 2 : 0)} rx="5" fill={chartColors[0]} />
          <text x={x + barWidth / 2} y={Math.max(y - 7, 12)} textAnchor="middle" fill="#d9d4ff" fontSize="11">{point.value}</text>
          <text x={x + barWidth / 2} y={height - 8} textAnchor="middle" fill="#8b94b9" fontSize="11">{point.label}</text>
        </>
      })()}
    </g>)}
  </svg>
}

function PieChart({ data }: { data: Record<string, number> }) {
  const ranked = entries(data).filter(([label, value]) => label !== 'Unknown' && value > 0)
  const slices = ranked.length > 6
    ? [...ranked.slice(0, 5), ['Other', ranked.slice(5).reduce((sum, [, value]) => sum + value, 0)] as [string, number]]
    : ranked
  const total = slices.reduce((sum, [, value]) => sum + value, 0)
  const center = 110
  const radius = 88
  let angle = 0
  const polar = (degrees: number) => {
    const radians = (degrees - 90) * Math.PI / 180
    return { x: center + radius * Math.cos(radians), y: center + radius * Math.sin(radians) }
  }

  if (!total) return <div className="grid min-h-56 place-items-center text-sm text-mute">No domain data available yet.</div>

  return <div className="mt-4 flex flex-wrap items-center justify-center gap-5">
    <svg viewBox="0 0 220 220" className="h-52 w-52 shrink-0" role="img" aria-label="Pie chart showing lead distribution by interested domain">
      {slices.length === 1
        ? <circle cx={center} cy={center} r={radius} fill={chartColors[0]} />
        : slices.map(([label, value], index) => {
          const sweep = value / total * 360
          const start = polar(angle)
          angle += sweep
          const end = polar(angle)
          const largeArc = sweep > 180 ? 1 : 0
          return <path
            key={label}
            d={`M${center} ${center} L${start.x} ${start.y} A${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y} Z`}
            fill={chartColors[index % chartColors.length]}
            stroke="#12182d"
            strokeWidth="2"
          />
        })}
    </svg>
    <ul className="min-w-[150px] flex-1 space-y-3">
      {slices.map(([label, value], index) => <li key={label} className="flex items-start gap-2 text-sm">
        <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: chartColors[index % chartColors.length] }} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{label}</span>
          <span className="text-xs text-mute">{value.toLocaleString('en-IN')} · {pct(value, total)}%</span>
        </span>
      </li>)}
    </ul>
  </div>
}

function CourseEnrollmentChart({ course, applicants, enrolled, scale }: { course: string; applicants: number; enrolled: number; scale: number }) {
  const bars = [
    { label: 'Applicants', value: applicants, color: chartColors[0] },
    { label: 'Enrolled', value: enrolled, color: chartColors[1] },
  ]

  return <div className="glass border border-line rounded-2xl p-5">
    <h2 className="font-display font-bold">{course}</h2>
    <p className="mt-1 text-xs text-mute">{enrolled} enrolled from {applicants} applicants</p>
    <div className="mt-5 space-y-4">
      {bars.map(bar => <div key={bar.label}>
        <div className="mb-1.5 flex items-center justify-between gap-3 text-sm">
          <span className="text-mute">{bar.label}</span>
          <span className="font-semibold">{bar.value.toLocaleString('en-IN')}</span>
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full transition-[width]" style={{ width: `${bar.value ? Math.max(bar.value / scale * 100, 2) : 0}%`, backgroundColor: bar.color }} />
        </div>
      </div>)}
    </div>
  </div>
}

function MetricCard({ label, value, detail, accent = 'text-web' }: { label: string; value: string; detail: string; accent?: string }) {
  return <div className="glass border border-line rounded-2xl p-4">
    <div className="flex items-center justify-between gap-2">
      <p className="text-sm text-mute">{label}</p>
      <span className={`h-2 w-2 rounded-full bg-current ${accent}`} />
    </div>
    <div className="mt-3 truncate font-display text-2xl font-bold">{value}</div>
    <p className="mt-1 text-xs text-mute">{detail}</p>
  </div>
}

export default function AnalyticsAgent() {
  const [result, setResult] = useState<Result | null>(null)
  const [prompt, setPrompt] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  async function run(question = '') {
    setLoading(true)
    setError('')
    try {
      const response = await apiFetch('/api/analytics', question ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: question }),
      } : {})
      const raw = await response.text()
      let body: unknown
      try {
        body = JSON.parse(raw)
      } catch {
        const contentType = response.headers.get('content-type') || 'unknown content type'
        throw new Error(`The local analytics endpoint returned ${response.status} ${contentType}, not JSON. Start the CRM with npm run dev from apps/crm.`)
      }
      if (!response.ok) {
        const message = isRecord(body) && typeof body.error === 'string' ? body.error : 'Analytics agent failed.'
        throw new Error(message)
      }
      if (!isResult(body)) throw new Error('The local analytics endpoint returned an unexpected response.')
      setResult(body)
      if (question) setPrompt('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analytics agent failed.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void run() }, [])

  if (loading && !result) return <div className="grid h-full place-items-center text-mute">
    <div className="flex items-center gap-3"><span className="h-4 w-4 animate-spin rounded-full border-2 border-web/30 border-t-web" />Loading live analytics…</div>
  </div>
  if (error && !result) return <div className="grid h-full place-items-center p-6">
    <div className="glass w-full max-w-lg rounded-2xl border border-line p-6">
      <h1 className="font-display text-2xl font-bold">Analytics unavailable</h1>
      <p className="mt-2 text-sm text-red-300">{error}</p>
      <button onClick={() => void run()} className="mt-5 rounded-xl bg-web px-4 py-2 text-sm font-semibold text-ink">Try again</button>
    </div>
  </div>
  if (!result) return null

  const { metrics } = result
  const topDomain = entries(metrics.byDomain).find(([name]) => name !== 'Unknown')
  const trackedDomains = Object.keys(metrics.byDomain).filter(name => name !== 'Unknown').length
  const courseScale = Math.max(...metrics.courseEnrollment.map(course => course.applicants), 1)
  const updatedAt = new Date(result.generatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })

  return <div className="h-full overflow-y-auto p-4 sm:p-6">
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-mute">Student lead performance</p>
          <h1 className="mt-1 font-display text-3xl font-bold">Analytics</h1>
          <p className="mt-1 text-sm text-mute">Live application trends and AI-powered insights.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-2 text-xs text-mute"><span className="h-2 w-2 rounded-full bg-wa" />Live data · updated {updatedAt}</span>
          <button onClick={() => void run()} disabled={loading} className="rounded-xl border border-line px-3 py-2 text-sm text-mute transition hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50">
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricCard label="Total leads" value={metrics.totalLeads.toLocaleString('en-IN')} detail="All submitted applications" />
        <MetricCard label="New this week" value={metrics.recentLeads.toLocaleString('en-IN')} detail="Submitted in the last 7 days" accent="text-wa" />
        <MetricCard label="Top interest" value={topDomain?.[0] || '—'} detail={topDomain ? `${topDomain[1]} applicants selected this` : 'No interest data yet'} accent="text-em" />
        <MetricCard label="Interests tracked" value={String(trackedDomains)} detail="Unique domains selected" />
      </section>

      <section className="grid gap-4 xl:grid-cols-5">
        <div className="glass border border-line rounded-2xl p-5 xl:col-span-3">
          <div>
            <h2 className="font-display text-lg font-bold">Monthly applications</h2>
            <p className="text-sm text-mute">Compare application counts · last six months</p>
          </div>
          <GrowthChart points={metrics.growth} />
        </div>

        <div className="glass border border-line rounded-2xl p-5 xl:col-span-2">
          <h2 className="font-display text-lg font-bold">Interest distribution</h2>
          <p className="text-sm text-mute">Share of applicants by selected domain</p>
          <PieChart data={metrics.byDomain} />
        </div>
      </section>

      <section className="grid gap-4 xl:grid-cols-5">
        <div className="glass border border-line rounded-2xl p-5 xl:col-span-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold">AI business insights</h2>
              <p className="text-sm text-mute">Grounded in your latest lead data</p>
            </div>
            <span className="rounded-full border border-web/20 bg-web/10 px-2.5 py-1 text-xs text-web">Groq AI</span>
          </div>
          <div className="mt-5 rounded-xl border border-line/70 bg-white/[0.03] p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-mute">Latest insight</p>
            <p className="whitespace-pre-line text-sm leading-6">{result.insight}</p>
            {loading && <p className="mt-3 text-xs text-mute">Checking the latest lead data and generating an answer…</p>}
          </div>
        </div>

        <div className="glass border border-line rounded-2xl p-5 xl:col-span-2">
          <h2 className="font-display text-lg font-bold">Ask your analytics agent</h2>
          <p className="mt-1 text-sm text-mute">Each answer uses a fresh snapshot of your leads.</p>
          <form onSubmit={event => { event.preventDefault(); if (prompt.trim()) void run(prompt.trim()) }} className="mt-5 space-y-3">
            <textarea
              value={prompt}
              onChange={event => setPrompt(event.target.value)}
              onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (prompt.trim() && !loading) void run(prompt.trim()) } }}
              rows={3}
              maxLength={500}
              placeholder="Ask about lead trends, interests, or follow-ups…"
              className="field resize-y"
            />
            <button disabled={!prompt.trim() || loading} className="w-full rounded-xl bg-web px-4 py-2.5 text-sm font-semibold text-ink transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50">
              {loading ? 'Thinking…' : 'Ask analytics agent'}
            </button>
          </form>
          {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
          <p className="mt-2 text-xs text-mute">Press Enter to ask · Shift+Enter for a new line</p>
        </div>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-display text-lg font-bold">Course enrollment comparison</h2>
          <p className="text-sm text-mute">Applicants compared with manually confirmed enrollments · same scale across all courses</p>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {metrics.courseEnrollment.map(course => <CourseEnrollmentChart key={course.course} {...course} scale={courseScale} />)}
        </div>
      </section>
    </div>
  </div>
}
