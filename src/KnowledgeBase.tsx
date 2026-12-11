import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from './supabase'

type KnowledgeDocument = {
  id: string
  title: string
  file_name: string
  mime_type: string
  size_bytes: number
  chunk_count: number
  created_at: string
  canDelete: boolean
}
type Source = { citation: number; documentId: string; title: string; fileName: string; chunkIndex: number; excerpt: string }
type Message = { role: 'user' | 'assistant'; content: string; sources?: Source[] }
type Props = { canAccess: boolean }

const exampleQuestions = [
  'What are the key points in our internship policy?',
  'How should I handle a new student enquiry?',
  'Summarize the most important process steps.',
]

async function request<T>(body?: Record<string, unknown>): Promise<T> {
  const response = await apiFetch('/api/knowledge-base', {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = typeof payload === 'object' && payload !== null && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : 'Knowledge Base request failed.'
    throw new Error(message)
  }
  return payload as T
}

async function extractText(file: File, reportStatus: (status: string) => void): Promise<string> {
  if (file.name.toLowerCase().endsWith('.pdf')) {
    const [pdfjs, pdfWorker] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker.default
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
    let ocrWorker: Awaited<ReturnType<(typeof import('tesseract.js'))['createWorker']>> | undefined
    try {
      const pages: string[] = []
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber)
        const content = await page.getTextContent()
        const pageText = content.items.map(item => 'str' in item ? item.str : '').join(' ').trim()
        if (pageText.length >= 40) {
          pages.push(pageText)
          continue
        }

        if (!ocrWorker) {
          reportStatus('Loading OCR to read scanned PDF pages…')
          const [tesseract, workerAsset] = await Promise.all([
            import('tesseract.js'),
            import('tesseract.js/dist/worker.min.js?url'),
          ])
          ocrWorker = await tesseract.createWorker('eng', undefined, { workerPath: workerAsset.default })
        }

        reportStatus(`Reading scanned PDF page ${pageNumber} of ${pdf.numPages}…`)
        const originalViewport = page.getViewport({ scale: 1 })
        const scale = Math.min(2, 2200 / Math.max(originalViewport.width, originalViewport.height))
        const viewport = page.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Could not prepare a PDF page for OCR.')
        await page.render({ canvasContext: context, viewport }).promise
        const recognized = await ocrWorker.recognize(canvas)
        const scannedText = recognized.data.text.trim()
        pages.push(scannedText.length > pageText.length ? scannedText : pageText)
        canvas.width = 0
        canvas.height = 0
      }
      return pages.join('\n')
    } finally {
      await ocrWorker?.terminate()
      await pdf.destroy()
    }
  }
  return file.text()
}

const formatBytes = (size: number) => size < 1024 * 1024 ? `${Math.max(1, Math.round(size / 1024))} KB` : `${(size / (1024 * 1024)).toFixed(1)} MB`
const formatDate = (date: string) => new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

export default function KnowledgeBase({ canAccess }: Props) {
  const fileInput = useRef<HTMLInputElement>(null)
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [question, setQuestion] = useState('')
  const [loading, setLoading] = useState(true)
  const [connected, setConnected] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [asking, setAsking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [uploadStatus, setUploadStatus] = useState('')

  const refresh = useCallback(async (clearError = true) => {
    try {
      const result = await request<{ documents: KnowledgeDocument[] }>()
      setDocuments(result.documents)
      setConnected(true)
      if (clearError) setError('')
    } catch (reason) {
      setConnected(false)
      setError(reason instanceof Error ? reason.message : 'Could not load Knowledge Base documents.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (canAccess) void refresh()
    else {
      setDocuments([])
      setConnected(false)
      setLoading(false)
    }
  }, [canAccess, refresh])

  const enabled = canAccess && connected

  const uploadFiles = async (files: File[]) => {
    if (!enabled || !files.length) return
    setUploading(true)
    setError('')
    setNotice('')
    let uploaded = 0
    try {
      for (const file of files) {
        const extension = file.name.split('.').pop()?.toLowerCase()
        if (!['pdf', 'md', 'txt'].includes(extension || '')) throw new Error(`${file.name}: use a PDF, Markdown, or TXT file.`)
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name}: files must be smaller than 20 MB.`)
        setUploadStatus(`Reading ${file.name}…`)
        const text = await extractText(file, setUploadStatus)
        setUploadStatus(`Indexing ${file.name}…`)
        await request({
          action: 'upload',
          fileName: file.name,
          mimeType: file.type || 'text/plain',
          sizeBytes: file.size,
          text,
        })
        uploaded++
      }
      setNotice(`${uploaded} document${uploaded === 1 ? '' : 's'} added and indexed. You can ask questions about them now.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not upload this document.')
    } finally {
      setUploading(false)
      setUploadStatus('')
      if (fileInput.current) fileInput.current.value = ''
      if (uploaded) await refresh(false)
    }
  }

  const ask = async (value = question) => {
    const prompt = value.trim()
    if (!enabled || !prompt || asking) return
    setQuestion('')
    setMessages(previous => [...previous, { role: 'user', content: prompt }])
    setAsking(true)
    setError('')
    try {
      const result = await request<{ answer: string; sources: Source[] }>({ action: 'ask', question: prompt })
      setMessages(previous => [...previous, { role: 'assistant', content: result.answer, sources: result.sources }])
    } catch (reason) {
      setQuestion(prompt)
      setError(reason instanceof Error ? reason.message : 'Could not answer this question.')
    } finally {
      setAsking(false)
    }
  }

  const deleteDocument = async (document: KnowledgeDocument) => {
    if (!enabled || !window.confirm(`Remove "${document.title}" from the shared Knowledge Base?`)) return
    setError('')
    try {
      await request({ action: 'delete', documentId: document.id })
      setDocuments(previous => previous.filter(item => item.id !== document.id))
      setNotice(`"${document.title}" was removed.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not delete this document.')
    }
  }

  const onFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) void uploadFiles(Array.from(event.target.files))
  }

  return <div className="h-full overflow-y-auto p-4 sm:p-6">
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-mute">Your team’s source of truth</p>
          <h1 className="mt-1 font-display text-3xl font-bold">Knowledge Base</h1>
          <p className="mt-1 text-sm text-mute">Bring your playbooks, policies, and answers into one searchable place. For price changes, upload the corrected source and remove outdated versions so follow-up emails use the current fee.</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-line bg-white/[0.03] px-3 py-2 text-xs text-mute">
          <span className="h-2 w-2 rounded-full bg-wa" /> Shared with your CRM team
        </span>
      </header>

      {!canAccess && <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-web/20 bg-web/5 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold">Knowledge Base is not connected</h2>
          <p className="mt-1 text-sm text-mute">This workspace is ready. Documents and AI answers will appear here when the shared data connection is enabled.</p>
        </div>
      </section>}

      <section className="relative overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-white via-white to-violet-50 p-5 sm:p-7">
        <div className="pointer-events-none absolute -right-10 -top-20 h-64 w-64 rounded-full bg-web/10 blur-3xl" />
        <div className="relative grid gap-6 lg:grid-cols-[1fr_auto] lg:items-center">
          <div className="max-w-2xl">
            <span className="inline-flex items-center gap-2 rounded-full border border-web/25 bg-web/10 px-3 py-1 text-xs font-medium text-web">
              <span>✦</span> RETRIEVAL-AUGMENTED AI
            </span>
            <h2 className="mt-4 font-display text-2xl font-bold sm:text-3xl">Answers grounded in how your team works.</h2>
            <p className="mt-2 max-w-xl text-sm leading-6 text-mute">Upload trusted documents. The Knowledge Base indexes them into searchable passages and gives the AI relevant context with source citations.</p>
          </div>
          <div className="flex flex-wrap gap-3 lg:justify-end">
            <div className="min-w-28 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3">
              <p className="text-xs text-mute">Documents</p><p className="mt-1 font-display text-2xl font-bold">{documents.length}</p>
            </div>
            <div className="min-w-28 rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3">
              <p className="text-xs text-mute">Indexed passages</p><p className="mt-1 font-display text-2xl font-bold">{documents.reduce((total, document) => total + document.chunk_count, 0)}</p>
            </div>
          </div>
        </div>
      </section>

      {error && <div role="alert" className="flex items-start justify-between gap-4 rounded-xl border border-red-400/25 bg-red-400/5 px-4 py-3 text-sm text-red-200">
        <span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error" className="text-red-200/70 hover:text-red-100">×</button>
      </div>}
      {notice && <div role="status" className="rounded-xl border border-wa/20 bg-wa/5 px-4 py-3 text-sm text-wa">{notice}</div>}

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(370px,.9fr)]">
        <section className="glass overflow-hidden rounded-2xl border border-line">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
            <div>
              <h2 className="font-display text-lg font-bold">Your documents</h2>
              <p className="mt-0.5 text-sm text-mute">PDF, Markdown, and plain text</p>
            </div>
            <button onClick={() => fileInput.current?.click()} disabled={!enabled || uploading} className="rounded-xl bg-web px-4 py-2.5 text-sm font-semibold text-ink transition hover:brightness-110 disabled:opacity-50">
              {!enabled ? 'Unavailable' : uploading ? 'Indexing…' : '＋ Add documents'}
            </button>
            <input ref={fileInput} type="file" accept=".pdf,.md,.txt,application/pdf,text/markdown,text/plain" multiple className="hidden" onChange={onFileChange} />
          </div>

          <button
            type="button"
            onClick={() => { if (enabled) fileInput.current?.click() }}
            onDragOver={event => { event.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); if (enabled) void uploadFiles(Array.from(event.dataTransfer.files)) }}
            className={`m-4 flex w-[calc(100%-2rem)] flex-col items-center rounded-2xl border border-dashed px-4 py-6 text-center transition ${dragging ? 'border-web bg-web/10' : 'border-line bg-white/[0.02] hover:border-web/50 hover:bg-white/[0.04]'} ${!enabled ? 'cursor-not-allowed opacity-60' : ''}`}
          >
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-web/10 text-lg text-web">↑</span>
            <span className="mt-3 text-sm font-medium">{!enabled ? 'Uploads are unavailable' : uploading ? 'Reading and indexing your documents…' : 'Drop files here or browse'}</span>
            <span className="mt-1 text-xs text-mute">{uploading ? uploadStatus : 'PDF, MD, TXT · up to 20 MB per file'}</span>
          </button>

          <div className="border-t border-line">
            {loading ? <div className="px-5 py-10 text-center text-sm text-mute">Loading shared documents…</div>
              : !enabled ? <div className="px-5 py-8 text-center">
                <p className="text-sm font-medium">No documents available</p>
                <p className="mt-1 text-sm text-mute">Shared documents will appear here when the Knowledge Base is connected.</p>
              </div>
              : documents.length ? <div className="divide-y divide-line/70">
                {documents.map(document => <article key={document.id} className="flex items-center gap-3 px-5 py-4 transition hover:bg-white/[0.02]">
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-web/15 bg-web/10 text-[11px] font-bold uppercase text-web">{document.file_name.split('.').pop()}</div>
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-semibold">{document.title}</h3>
                    <p className="mt-1 truncate text-xs text-mute">{document.file_name} · {formatBytes(document.size_bytes)} · {document.chunk_count} passages</p>
                  </div>
                  <time className="hidden shrink-0 text-xs text-mute sm:block">{formatDate(document.created_at)}</time>
                  {document.canDelete && <button onClick={() => void deleteDocument(document)} aria-label={`Delete ${document.title}`} title="Remove document" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-mute transition hover:bg-red-400/10 hover:text-red-300">×</button>}
                </article>)}
              </div> : <div className="px-5 py-8 text-center">
                <p className="text-sm font-medium">Your knowledge starts here</p>
                <p className="mt-1 text-sm text-mute">Add a guide or policy to make it searchable for your team.</p>
              </div>}
          </div>
        </section>

        <section className="glass flex min-h-[620px] flex-col overflow-hidden rounded-2xl border border-line">
          <div className="flex items-center gap-3 border-b border-line px-5 py-4">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-web/10 text-lg text-web">✦</div>
            <div className="min-w-0 flex-1">
              <h2 className="font-display font-bold">Knowledge assistant</h2>
              <p className="text-xs text-mute">Answers with references from your documents</p>
            </div>
            <span className="rounded-full border border-line px-2.5 py-1 text-[10px] font-medium text-mute">GROQ AI</span>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
            {!messages.length && <div className="flex h-full min-h-64 flex-col justify-center">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-web/10 text-2xl text-web">✦</div>
              <h3 className="mt-4 text-center font-display text-lg font-bold">Ask your team’s knowledge</h3>
              <p className="mx-auto mt-1 max-w-xs text-center text-sm text-mute">Questions are matched to relevant passages and answered with citations.</p>
              <div className="mt-5 space-y-2">
                {exampleQuestions.map(example => <button key={example} disabled={!enabled || !documents.length || asking} onClick={() => { setQuestion(example); void ask(example) }} className="w-full rounded-xl border border-line bg-white/[0.02] px-3 py-2.5 text-left text-xs text-mute transition hover:border-web/40 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50">{example}</button>)}
              </div>
            </div>}
            {messages.map((message, index) => <div key={`${message.role}-${index}`} className={message.role === 'user' ? 'ml-8 rounded-2xl rounded-br-md bg-web/15 px-4 py-3 text-sm' : 'mr-3 rounded-2xl rounded-bl-md border border-line bg-white/[0.03] px-4 py-3 text-sm'}>
              <p className="whitespace-pre-line leading-6">{message.content}</p>
              {message.sources?.length ? <div className="mt-4 border-t border-line/70 pt-3">
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-mute">Sources</p>
                <div className="space-y-2">
                  {message.sources.map(source => <div key={`${source.documentId}-${source.chunkIndex}`} className="rounded-lg bg-white/[0.03] p-2.5">
                    <p className="text-xs font-medium text-web">[{source.citation}] {source.title} · passage {source.chunkIndex + 1}</p>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-mute">{source.excerpt}</p>
                  </div>)}
                </div>
              </div> : null}
            </div>)}
            {asking && <div className="mr-3 rounded-2xl rounded-bl-md border border-line bg-white/[0.03] px-4 py-3 text-sm text-mute">Searching documents and drafting an answer…</div>}
          </div>

          <form onSubmit={event => { event.preventDefault(); void ask() }} className="border-t border-line p-4">
            <div className="flex items-end gap-2 rounded-xl border border-line bg-white/[0.03] p-2 focus-within:border-web/50">
              <textarea value={question} onChange={event => setQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void ask() } }} rows={2} maxLength={1000} disabled={!enabled || !documents.length || asking} placeholder={!enabled ? 'Connect the local Knowledge Base' : documents.length ? 'Ask a question about your documents…' : 'Add a document to start asking'} className="min-h-12 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-mute/70 disabled:cursor-not-allowed" />
              <button type="submit" disabled={!enabled || !question.trim() || !documents.length || asking} aria-label="Send question" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-web text-lg font-semibold text-ink transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40">↑</button>
            </div>
            <p className="mt-2 text-center text-[10px] text-mute">Knowledge Base answers can make mistakes. Check the cited source.</p>
          </form>
        </section>
      </div>
    </div>
  </div>
}
