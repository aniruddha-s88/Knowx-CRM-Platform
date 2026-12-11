import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import AnalyticsAgent from './AnalyticsAgent';
import KnowledgeBase from './KnowledgeBase';
import LoginActivity, { type LoginActivityEvent } from './LoginActivity';
import { apiFetch, LIVE, sb } from './supabase';

type Channel = 'wa' | 'em' | 'web'; type View = 'dashboard' | 'inbox' | 'contacts' | 'confirmedStudents' | 'analytics' | 'knowledge' | 'followUpAgent' | 'emailFollowups' | 'loginActivity';
type Stage = 0 | 1 | 2 | 3;
type Message = { d: 'in' | 'out'; ch: Channel; t: string; subject?: string; m: string; ts?: string };
type Contact = { id: number | string; contactId?: string; name: string; co: string; area: string; phone: string; email: string; branch?: string; duration?: string; isEnrolled?: boolean; stage: Stage; val: number; own: string; tags: string[]; unread: number; msgs: Message[]; ts?: string };
type PreparedDraft = { contactId: number | string; channel: 'wa' | 'em'; message: string; subject: string };
type StudentLeadMessage = { id: string; student_lead_id: string; direction: 'in' | 'out'; channel: 'wa' | 'em'; body: string; subject?: string | null; created_at: string; external_id?: string | null };
type StudentLeadRow = { id: string; full_name: string; email_address?: string; college_university: string; whatsapp_number: string; engineering_branch: string; duration: string; is_enrolled?: boolean; submitted_at?: string; contact_id?: string; unread_count?: number; messages?: StudentLeadMessage[] };
type EmailFollowup = {
 id: string;
 student_lead_id: string;
 step: number;
 due_at: string;
 status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';
 attempt_count: number;
 updated_at: string;
 sent_at: string | null;
 ai_subject: string | null;
 ai_body: string | null;
 last_error: string | null;
 lead: { id: string; full_name: string; email_address: string | null } | null;
};
type EmailAutomationLead = {
 id: string;
 full_name: string;
 email_address: string | null;
 interested_domain: string;
 duration: string;
 email_automation_mode: 'app' | 'n8n';
 welcome_email_status: 'pending' | 'sending' | 'sent' | 'failed';
 course_email_status: 'pending' | 'sending' | 'sent' | 'failed';
 email_opt_out_at: string | null;
 submitted_at: string | null;
 followup_count: number;
};
type FollowupDiagnostics = { totalLeads: number; n8nLeads: number; courseEmailSent: number; optedOut: number; eligibleToSchedule: number };

function isRecord(value: unknown): value is Record<string, unknown> {
 return typeof value === 'object' && value !== null;
}

function isStudentLeadRow(value: unknown): value is StudentLeadRow {
 if (!isRecord(value)) return false;
 return typeof value.id === 'string'
  && typeof value.full_name === 'string'
  && (value.email_address === undefined || typeof value.email_address === 'string')
  && typeof value.college_university === 'string'
  && typeof value.whatsapp_number === 'string'
  && typeof value.engineering_branch === 'string'
  && typeof value.duration === 'string'
  && (value.is_enrolled === undefined || typeof value.is_enrolled === 'boolean')
  && (value.unread_count === undefined || typeof value.unread_count === 'number')
  && (value.submitted_at === undefined || typeof value.submitted_at === 'string')
  && (value.contact_id === undefined || typeof value.contact_id === 'string')
  && (value.messages === undefined || (Array.isArray(value.messages) && value.messages.every(message =>
    isRecord(message)
    && typeof message.id === 'string'
    && typeof message.student_lead_id === 'string'
    && (message.direction === 'in' || message.direction === 'out')
    && (message.channel === 'wa' || message.channel === 'em')
    && typeof message.body === 'string'
    && (message.subject === undefined || message.subject === null || typeof message.subject === 'string')
    && typeof message.created_at === 'string'
    && (message.external_id === undefined || message.external_id === null || typeof message.external_id === 'string')
  )));
}

const WHATSAPP_ENABLED = import.meta.env.VITE_WHATSAPP_ENABLED === 'true';
const STAGES = ['New lead', 'Reviewed', 'Contacted', 'Archived'] as const;
const CHANNELS: Record<Channel, { name: string; color: string; bg: string; label: string }> = { wa: { name: 'WhatsApp', color: 'text-wa', bg: 'bg-wa/15', label: 'W' }, em: { name: 'Email', color: 'text-em', bg: 'bg-em/15', label: '@' }, web: { name: 'Website', color: 'text-web', bg: 'bg-web/15', label: '◉' } };
const initials = (n: string) => n.split(' ').map(x => x[0]).join('').slice(0,2); const time = () => new Date().toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'});
function Badge({ ch }: { ch: Channel }) { const x = CHANNELS[ch]; return <span className={`inline-flex items-center justify-center w-5 h-5 rounded-md text-[11px] font-semibold ${x.bg} ${x.color}`}>{x.label}</span>; }
function Toast({ text }: { text: string }) { return text ? <div className="fixed bottom-5 left-1/2 -translate-x-1/2 glass border border-line rounded-xl px-4 py-2 text-sm z-50">{text}</div> : null; }
function ErrorBanner({text,dismiss}:{text:string;dismiss:()=>void}){return text?<div role="alert" className="fixed right-4 top-4 z-50 flex max-w-lg items-start gap-4 rounded-xl border border-red-400/25 bg-ink/95 px-4 py-3 text-sm text-red-200 shadow-xl"><span>{text}</span><button onClick={dismiss} aria-label="Dismiss error" className="text-red-200/70 hover:text-red-100">×</button></div>:null}

function SignInGate() {
 const [email,setEmail]=useState('');
 const [password,setPassword]=useState('');
 const [error,setError]=useState('');
 const [submitting,setSubmitting]=useState(false);
 const submit=async(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  if(!sb)return;
  setSubmitting(true);
  setError('');
  try{
   const {error:authError}=await sb.auth.signInWithPassword({email:email.trim(),password});
   if(authError)throw authError;
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not sign in.');}
  finally{setSubmitting(false);}
 };
 return <main className="grid min-h-screen place-items-center bg-slate-50 p-4 text-slate-900">
  <form onSubmit={event=>void submit(event)} className="w-full max-w-sm rounded-2xl border border-line bg-white p-6 shadow-xl">
   <h1 className="font-display text-2xl font-bold">Sign in to KnowX CRM</h1>
   <p className="mt-2 text-sm text-mute">Use your team account.</p>
   <label className="mt-5 block text-sm font-medium">Email
    <input type="email" autoComplete="username" required value={email} onChange={event=>setEmail(event.target.value)} className="field mt-1"/>
   </label>
   <label className="mt-4 block text-sm font-medium">Password
    <input type="password" autoComplete="current-password" required value={password} onChange={event=>setPassword(event.target.value)} className="field mt-1"/>
   </label>
   {error&&<p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
   <button type="submit" disabled={submitting} className="mt-5 w-full rounded-xl bg-violet-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{submitting?'Signing in…':'Sign in'}</button>
  </form>
 </main>;
}

function leadDate(contact: Contact) {
 const firstWebMessage = contact.msgs.find(message => message.ch === 'web');
 return contact.ts || firstWebMessage?.ts || contact.msgs[0]?.ts;
}

function dateKey(value?: string) {
 if (!value) return '';
 const date = new Date(value);
 if (!Number.isFinite(date.getTime())) return '';
 return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

function formatDateTime(value?: string | null) {
 if (!value) return '—';
 const date = new Date(value);
 return Number.isFinite(date.getTime())
  ? date.toLocaleString('en-IN', {dateStyle:'medium',timeStyle:'short'})
  : '—';
}

function relativeTime(value?: string) {
 if (!value) return '—';
 const timestamp = Date.parse(value);
 if (!Number.isFinite(timestamp)) return '—';
 const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
 if (minutes < 1) return 'Just now';
 if (minutes < 60) return `${minutes}m ago`;
 const hours = Math.floor(minutes / 60);
 if (hours < 24) return `${hours}h ago`;
 const days = Math.floor(hours / 24);
 return `${days}d ago`;
}

function LeadActivityChart({contacts}: {contacts: Contact[]}) {
 const today = new Date();
 const points = Array.from({length: 7}, (_, index) => {
  const date = new Date(today);
  date.setDate(today.getDate() - (6 - index));
  date.setHours(0, 0, 0, 0);
  const count = contacts.filter(contact => {
   const value = leadDate(contact);
   if (!value) return false;
   const submitted = new Date(value);
   return Number.isFinite(submitted.getTime()) && submitted.toDateString() === date.toDateString();
  }).length;
  return {label: date.toLocaleDateString('en-IN', {weekday: 'short'}), count};
 });
 const maximum = Math.max(...points.map(point => point.count), 1);
 const coordinates = points.map((point, index) => ({
  ...point,
  x: 42 + index * 82,
  y: 145 - (point.count / maximum) * 112,
 }));
 const line = coordinates.map(point => `${point.x},${point.y}`).join(' ');
 const area = `42,145 ${line} 534,145`;

 return <div className="mt-5">
  <svg viewBox="0 0 570 190" role="img" aria-label="Daily lead activity over the last seven days" className="h-48 w-full overflow-visible">
   {[0, 1, 2, 3].map(row => {
    const y = 33 + row * 37;
    return <g key={row}>
     <line x1="42" x2="534" y1={y} y2={y} stroke="#e9edf5" strokeDasharray="4 5"/>
     <text x="4" y={y + 4} fill="#8992a5" fontSize="10">{Math.round(maximum * (3 - row) / 3)}</text>
    </g>;
   })}
   <polygon points={area} fill="url(#lead-area)"/>
   <defs><linearGradient id="lead-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#6558f5" stopOpacity=".18"/><stop offset="100%" stopColor="#6558f5" stopOpacity="0"/></linearGradient></defs>
   <polyline points={line} fill="none" stroke="#6558f5" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
   {coordinates.map((point, index) => <g key={`${point.label}-${index}`}>
    <circle cx={point.x} cy={point.y} r="4" fill="white" stroke="#6558f5" strokeWidth="2"/>
    <text x={point.x} y="171" textAnchor="middle" fill="#8992a5" fontSize="10">{point.label}</text>
   </g>)}
  </svg>
  {!contacts.some(contact => leadDate(contact)) && <p className="text-center text-xs text-mute">Lead activity will appear here when dated applications are available.</p>}
 </div>;
}

function Dashboard({contacts,setView,onOpenLead}:{contacts:Contact[];setView:(v:View)=>void;onOpenLead:(id:number|string)=>void}) {
 const unreadCount = contacts.reduce((total, contact) => total + contact.unread, 0);
 const newLeads = contacts.filter(contact => contact.stage === 0).length;
 const confirmed = contacts.filter(contact => contact.isEnrolled || contact.tags.includes('Confirmed student')).length;
 const messageCount = contacts.reduce((total, contact) => total + contact.msgs.length, 0);
 const attention = contacts.filter(contact => contact.unread > 0).sort((a, b) => b.unread - a.unread).slice(0, 4);
 const sourceCounts = (['web', 'wa', 'em'] as Channel[]).map(channel => ({
  channel,
  count: contacts.filter(contact => (contact.msgs.find(message => message.d === 'in') || contact.msgs[0])?.ch === channel).length,
 }));
 const totalSources = sourceCounts.reduce((total, source) => total + source.count, 0);
 const sourceColors: Record<Channel, string> = {web: '#6558f5', wa: '#20b26b', em: '#f4a73b'};
 let offset = 0;
 const slices = sourceCounts.map(source => {
  const start = offset;
  offset += totalSources ? source.count / totalSources * 100 : 0;
  return `${sourceColors[source.channel]} ${start}% ${offset}%`;
 });
 const sourceGradient = totalSources
  ? `conic-gradient(${slices.join(',')})`
  : 'conic-gradient(#e9edf5 0 100%)';
 const greeting = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';
 const today = new Date().toLocaleDateString('en-IN', {weekday: 'long', day: 'numeric', month: 'long'});
 const recentLeads = [...contacts].sort((a, b) => Date.parse(leadDate(b) || '') - Date.parse(leadDate(a) || '')).slice(0, 6);
 const metrics = [
  {label: 'Total leads', value: contacts.length, detail: 'All contacts in your CRM', icon: '♙', tone: 'bg-violet-50 text-violet-600'},
  {label: 'New leads', value: newLeads, detail: 'Awaiting your first review', icon: '✦', tone: 'bg-blue-50 text-blue-600'},
  {label: 'Unread messages', value: unreadCount, detail: 'Conversations to follow up', icon: '✉', tone: 'bg-emerald-50 text-emerald-600'},
  {label: 'Confirmed students', value: confirmed, detail: `${messageCount} messages logged`, icon: '✓', tone: 'bg-amber-50 text-amber-600'},
 ];

 return <div className="h-full overflow-y-auto px-4 py-6 sm:px-6 lg:px-8">
  <div className="mx-auto max-w-[1500px] space-y-6">
   <header className="flex flex-wrap items-end justify-between gap-4">
    <div>
     <p className="text-sm font-medium text-web">KNOWX CRM · BUSINESS OVERVIEW</p>
     <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">{greeting}, team</h1>
     <p className="mt-2 text-sm text-mute">A clear view of your student leads and conversations.</p>
    </div>
    <div className="flex items-center gap-3">
     <span className="hidden rounded-xl border border-line bg-white px-3 py-2 text-sm text-mute sm:inline-flex">▦ &nbsp; {today}</span>
     <button onClick={() => setView('inbox')} className="rounded-xl bg-web px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-violet-700">Open inbox <span aria-hidden="true">→</span></button>
    </div>
   </header>

   <section aria-label="CRM overview metrics" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
    {metrics.map(metric => <article key={metric.label} className="rounded-2xl border border-line bg-white p-5 shadow-card">
     <div className="flex items-start justify-between gap-3">
      <div><p className="text-sm font-medium text-mute">{metric.label}</p><p className="mt-3 font-display text-3xl font-bold tracking-tight text-slate-900">{metric.value.toLocaleString('en-IN')}</p></div>
      <span className={`grid h-11 w-11 place-items-center rounded-xl text-lg ${metric.tone}`} aria-hidden="true">{metric.icon}</span>
     </div>
     <p className="mt-3 text-xs text-mute">{metric.detail}</p>
    </article>)}
   </section>

   <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
    <section className="rounded-2xl border border-line bg-white p-5 shadow-card xl:col-span-6">
     <div className="flex items-start justify-between gap-3">
      <div><h2 className="font-display text-lg font-bold text-slate-900">Lead activity</h2><p className="mt-1 text-sm text-mute">Applications and enquiries received over the last seven days</p></div>
      <span className="rounded-full bg-violet-50 px-3 py-1 text-xs font-semibold text-violet-700">Last 7 days</span>
     </div>
     <LeadActivityChart contacts={contacts}/>
    </section>

    <section className="rounded-2xl border border-line bg-white p-5 shadow-card xl:col-span-3">
     <div><h2 className="font-display text-lg font-bold text-slate-900">Channel activity</h2><p className="mt-1 text-sm text-mute">First recorded channel per contact</p></div>
     <div className="mt-6 flex items-center justify-center">
      <div className="relative grid h-36 w-36 place-items-center rounded-full" style={{background: sourceGradient}}>
       <div className="grid h-24 w-24 place-items-center rounded-full bg-white text-center shadow-inner"><div><p className="font-display text-2xl font-bold text-slate-900">{totalSources}</p><p className="text-[11px] text-mute">with activity</p></div></div>
      </div>
     </div>
     <div className="mt-6 space-y-3">{sourceCounts.map(source => <div key={source.channel} className="flex items-center gap-2 text-sm">
      <span className="h-2.5 w-2.5 rounded-full" style={{backgroundColor: sourceColors[source.channel]}}/>
      <span className="flex-1 text-slate-700">{CHANNELS[source.channel].name}</span><span className="font-semibold text-slate-900">{source.count}</span>
     </div>)}</div>
    </section>

    <section className="overflow-hidden rounded-2xl border border-violet-100 bg-gradient-to-br from-violet-50 via-white to-indigo-50 p-5 shadow-card xl:col-span-3">
     <div className="flex items-center gap-2"><span className="grid h-9 w-9 place-items-center rounded-xl bg-violet-100 text-lg text-violet-700" aria-hidden="true">✦</span><div><h2 className="font-display font-bold text-slate-900">AI follow-up assistant</h2><p className="text-xs text-mute">Thoughtful replies, faster</p></div></div>
     <p className="mt-5 text-sm leading-6 text-slate-600">Find conversations waiting for a response and prepare a draft for your review.</p>
     <button onClick={() => setView('followUpAgent')} className="mt-5 w-full rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-700">Open assistant <span aria-hidden="true">→</span></button>
     <p className="mt-3 text-center text-xs text-mute">You review every draft before sending.</p>
    </section>

    <section className="overflow-hidden rounded-2xl border border-line bg-white shadow-card xl:col-span-9">
     <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
      <div><h2 className="font-display text-lg font-bold text-slate-900">Recent leads</h2><p className="mt-1 text-sm text-mute">Latest contacts and their conversation status</p></div>
      <button onClick={() => setView('contacts')} className="text-sm font-semibold text-web hover:text-violet-800">View all leads <span aria-hidden="true">→</span></button>
     </div>
     {recentLeads.length ? <div className="overflow-x-auto">
      <table className="w-full min-w-[700px] text-left text-sm">
       <thead><tr className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-mute">{['Name', 'College / organization', 'Channel', 'Status', 'Last activity'].map(label => <th key={label} className="px-5 py-3">{label}</th>)}</tr></thead>
       <tbody>{recentLeads.map(contact => {
        const source = (contact.msgs.find(message => message.d === 'in') || contact.msgs[0])?.ch;
        const statusTone = contact.stage === 2 ? 'bg-emerald-50 text-emerald-700' : contact.stage === 0 ? 'bg-blue-50 text-blue-700' : contact.stage === 3 ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-700';
        const lastMessage = contact.msgs[contact.msgs.length - 1];
        return <tr key={contact.id} onClick={() => onOpenLead(contact.id)} className="cursor-pointer border-t border-line/70 transition hover:bg-slate-50">
         <td className="px-5 py-3.5"><div className="flex items-center gap-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-violet-100 text-xs font-bold text-violet-700">{initials(contact.name)}</span><span className="font-semibold text-slate-900">{contact.name}</span></div></td>
         <td className="max-w-[220px] truncate px-5 py-3.5 text-slate-600">{contact.co.split(' · ')[0]}</td>
         <td className="px-5 py-3.5">{source ? <span className="inline-flex items-center gap-2 text-slate-700"><Badge ch={source}/>{CHANNELS[source].name}</span> : <span className="text-mute">—</span>}</td>
         <td className="px-5 py-3.5"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusTone}`}>{STAGES[contact.stage]}</span></td>
         <td className="px-5 py-3.5 text-slate-500">{relativeTime(lastMessage?.ts || contact.ts)}</td>
        </tr>;
       })}</tbody>
      </table>
     </div> : <div className="px-5 py-12 text-center"><p className="font-semibold text-slate-800">Your leads will appear here</p><p className="mt-1 text-sm text-mute">New applications and conversations show up as they arrive.</p></div>}
    </section>

    <section className="rounded-2xl border border-line bg-white p-5 shadow-card xl:col-span-3">
     <div className="flex items-center justify-between gap-2"><div><h2 className="font-display text-lg font-bold text-slate-900">Needs attention</h2><p className="mt-1 text-sm text-mute">Unread conversations</p></div><span className="rounded-full bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">{unreadCount}</span></div>
     {attention.length ? <div className="mt-4 divide-y divide-line/70">{attention.map(contact => <button key={contact.id} onClick={() => onOpenLead(contact.id)} className="flex w-full items-center gap-3 py-3 text-left transition hover:bg-slate-50">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-blue-50 text-xs font-bold text-blue-700">{initials(contact.name)}</span>
      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-900">{contact.name}</span><span className="block truncate text-xs text-mute">{contact.msgs[contact.msgs.length - 1]?.t || 'New conversation'}</span></span>
      <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-semibold text-violet-700">{contact.unread}</span>
     </button>)}</div> : <div className="mt-5 rounded-xl bg-emerald-50 p-4"><p className="text-sm font-semibold text-emerald-800">Inbox is clear</p><p className="mt-1 text-xs leading-5 text-emerald-700">Unread conversations will appear here.</p></div>}
     <button onClick={() => setView('inbox')} className="mt-4 w-full rounded-xl border border-line px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">Go to inbox</button>
    </section>
   </div>
  </div>
 </div>;
}

function Analytics({live}:{live:boolean}){return live?<AnalyticsAgent/>:<div className="h-full overflow-y-auto p-6 space-y-6"><header><p className="text-sm text-mute">Student lead performance</p><h1 className="mt-1 font-display text-3xl font-bold">Analytics</h1><p className="mt-1 text-sm text-mute">Lead trends and AI insights from your CRM.</p></header><section className="glass max-w-2xl rounded-2xl border border-line p-6"><h2 className="font-display text-lg font-bold">Analytics will appear here</h2><p className="mt-2 text-sm text-mute">Configure the Supabase URL and anon key to load live metrics.</p></section></div>}

function FollowUpAgent({contacts,onOpen,whatsappEnabled}:{contacts:Contact[];onOpen:(id:number|string,draft:Omit<PreparedDraft,'contactId'>)=>void;whatsappEnabled:boolean}){
 const [channels,setChannels]=useState<Record<string,'wa'|'em'>>({});
 const [drafts,setDrafts]=useState<Record<string,{message:string;subject:string}>>({});
 const [generating,setGenerating]=useState<string|null>(null);
 const [error,setError]=useState('');
 const needsFollowUp=contacts.filter(contact=>{
  if(contact.stage===3)return false;
  const lastInbound=contact.msgs.reduce((last,message,index)=>message.d==='in'?index:last,-1);
  const lastOutbound=contact.msgs.reduce((last,message,index)=>message.d==='out'?index:last,-1);
  return lastInbound>=0&&lastInbound>lastOutbound;
 });
 const generate=async(contact:Contact)=>{
  const key=String(contact.id);
  const channel=channels[key]||(whatsappEnabled?'wa':'em');
  const application=contact.msgs.find(message=>message.ch==='web'&&message.t.startsWith('Internship application.'));
  const details=application?.t.match(/Branch: (.+)\. Duration: (.+)\./);
  setGenerating(key);
  setError('');
  try{
   const response=await apiFetch('/api/follow-up/draft',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
    channel,
    lead:{name:contact.name,college:contact.co.split(' · ')[0],branch:contact.branch||details?.[1]||'',duration:contact.duration||details?.[2]||''},
    conversation:contact.msgs.slice(-8).map(message=>({direction:message.d,text:message.t})),
   })});
   const payload:unknown=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not generate a draft (${response.status}).`);
   if(!isRecord(payload)||typeof payload.message!=='string'||typeof payload.subject!=='string')throw new Error('The follow-up API returned an unexpected response.');
   const message=payload.message;
   const subject=payload.subject;
   setDrafts(previous=>({...previous,[key]:{message,subject}}));
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not generate a draft.');}
  finally{setGenerating(null);}
 };
 return <div className="h-full overflow-y-auto p-6 space-y-6">
  <header><p className="text-sm text-mute">Lead engagement</p><h1 className="mt-1 font-display text-3xl font-bold">Follow-up Agent</h1><p className="mt-1 text-sm text-mute">Finds leads whose latest message is waiting for a reply. Generate, review, and edit an AI draft before choosing to send it.</p></header>
  {error&&<div role="alert" className="max-w-4xl rounded-xl border border-red-400/25 bg-red-400/5 px-4 py-3 text-sm text-red-200">{error}</div>}
  {needsFollowUp.length?<section className="glass max-w-4xl overflow-hidden rounded-2xl border border-line">
   <div className="border-b border-line px-5 py-4"><h2 className="font-display text-lg font-bold">Reply needed</h2><p className="mt-1 text-sm text-mute">{needsFollowUp.length} lead{needsFollowUp.length===1?'':'s'} whose latest message is inbound</p></div>
   <div className="divide-y divide-line/70">{needsFollowUp.map(contact=>{
    const key=String(contact.id);
    const channel=channels[key]||(whatsappEnabled?'wa':'em');
    const draft=drafts[key];
    return <article key={key} className="space-y-4 px-5 py-5">
     <div className="flex flex-wrap items-center gap-4">
       <div className="grid h-10 w-10 place-items-center rounded-full bg-violet-100 text-sm font-semibold text-violet-700">{initials(contact.name)}</div>
      <div className="min-w-0 flex-1"><h3 className="truncate text-sm font-semibold">{contact.name}</h3><p className="mt-1 text-xs text-mute">{contact.co.split(' · ')[0]}{contact.branch||contact.duration?` · ${contact.branch||''}${contact.branch&&contact.duration?' · ':''}${contact.duration||''}`:''}</p><p className="mt-2 text-sm text-mute">Review the latest conversation before sending a reply.</p></div>
      <select value={channel} onChange={event=>{const nextChannel=event.target.value==='wa'&&whatsappEnabled?'wa':'em';setChannels(previous=>({...previous,[key]:nextChannel}));setDrafts(previous=>{const next={...previous};delete next[key];return next;});}} className="rounded-lg border border-line bg-pane px-3 py-2 text-sm">
       {whatsappEnabled&&<option value="wa">WhatsApp</option>}<option value="em">Email</option>
      </select>
      <button onClick={()=>void generate(contact)} disabled={generating!==null} className="rounded-xl bg-web px-3 py-2 text-sm font-semibold text-ink transition hover:brightness-110 disabled:opacity-50">{generating===key?'Drafting…':draft?'Regenerate draft':'Generate AI draft'}</button>
     </div>
     {draft&&<div className="space-y-3 rounded-xl border border-line bg-white/[0.02] p-4">
      {channel==='em'&&<input value={draft.subject} onChange={event=>setDrafts(previous=>({...previous,[key]:{...draft,subject:event.target.value}}))} maxLength={200} placeholder="Email subject" className="field"/>}
      <textarea value={draft.message} onChange={event=>setDrafts(previous=>({...previous,[key]:{...draft,message:event.target.value}}))} maxLength={4096} rows={4} aria-label={`Follow-up draft for ${contact.name}`} className="field resize-y"/>
      <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-xs text-mute">AI-generated; review and edit before sending. Nothing is sent automatically.</p><button onClick={()=>onOpen(contact.id,{channel,message:draft.message,subject:draft.subject})} disabled={!draft.message.trim()||(channel==='em'&&!draft.subject.trim())} className="rounded-xl border border-line px-3 py-2 text-sm transition hover:bg-white/5 disabled:opacity-50">Review in inbox</button></div>
     </div>}
    </article>
   })}</div>
  </section>:<section className="glass max-w-2xl rounded-2xl border border-line p-6"><h2 className="font-display text-lg font-bold">You’re all caught up</h2><p className="mt-2 text-sm text-mute">New leads without a logged response will appear here.</p></section>}
 </div>
}

function isEmailFollowup(value: unknown): value is EmailFollowup {
 if (!isRecord(value)) return false;
 const lead = value.lead;
 return typeof value.id === 'string'
  && typeof value.student_lead_id === 'string'
  && typeof value.step === 'number'
  && typeof value.due_at === 'string'
  && ['pending','sending','sent','failed','cancelled'].includes(String(value.status))
  && typeof value.attempt_count === 'number'
  && typeof value.updated_at === 'string'
  && (value.sent_at === null || typeof value.sent_at === 'string')
  && (value.ai_subject === null || typeof value.ai_subject === 'string')
  && (value.ai_body === null || typeof value.ai_body === 'string')
  && (value.last_error === null || typeof value.last_error === 'string')
  && (lead === null || (isRecord(lead)
   && typeof lead.id === 'string'
   && typeof lead.full_name === 'string'
   && (lead.email_address === null || typeof lead.email_address === 'string')));
}

function isEmailAutomationLead(value: unknown): value is EmailAutomationLead {
 if (!isRecord(value)) return false;
 return typeof value.id === 'string'
  && typeof value.full_name === 'string'
  && (value.email_address === null || typeof value.email_address === 'string')
  && typeof value.interested_domain === 'string'
  && typeof value.duration === 'string'
  && (value.email_automation_mode === 'app' || value.email_automation_mode === 'n8n')
  && ['pending','sending','sent','failed'].includes(String(value.welcome_email_status))
  && ['pending','sending','sent','failed'].includes(String(value.course_email_status))
  && (value.email_opt_out_at === null || typeof value.email_opt_out_at === 'string')
  && (value.submitted_at === null || typeof value.submitted_at === 'string')
  && typeof value.followup_count === 'number';
}

function followupActivityTimestamp(item: EmailFollowup) {
 return item.sent_at || (item.status==='pending'||item.status==='sending'?item.due_at:item.updated_at);
}

function EmailFollowups(){
 const [followups,setFollowups]=useState<EmailFollowup[]>([]);
 const [leads,setLeads]=useState<EmailAutomationLead[]>([]);
 const [activityDate,setActivityDate]=useState('');
 const [loading,setLoading]=useState(true);
 const [refreshing,setRefreshing]=useState(false);
 const [error,setError]=useState('');
 const [diagnostics,setDiagnostics]=useState<FollowupDiagnostics|null>(null);
 const [excelOptionsOpen,setExcelOptionsOpen]=useState(false);
 const [excelViewOpen,setExcelViewOpen]=useState(false);
 const [excelError,setExcelError]=useState('');
 const [excelDownloading,setExcelDownloading]=useState(false);
 const refresh=useCallback(async()=>{
  setRefreshing(true);
  try{
   const response=await apiFetch('/api/crm/student-email-followups');
   const payload:unknown=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not load email follow-ups (${response.status}).`);
   if(!isRecord(payload)||!Array.isArray(payload.followups)||!payload.followups.every(isEmailFollowup)||!Array.isArray(payload.leads)||!payload.leads.every(isEmailAutomationLead))throw new Error('The email follow-ups API returned an unexpected response.');
   setFollowups(payload.followups);
   setLeads(payload.leads);
   if(isRecord(payload.diagnostics)
    &&typeof payload.diagnostics.totalLeads==='number'
    &&typeof payload.diagnostics.n8nLeads==='number'
    &&typeof payload.diagnostics.courseEmailSent==='number'
    &&typeof payload.diagnostics.optedOut==='number'
    &&typeof payload.diagnostics.eligibleToSchedule==='number'){
    setDiagnostics({
     totalLeads:payload.diagnostics.totalLeads,
     n8nLeads:payload.diagnostics.n8nLeads,
     courseEmailSent:payload.diagnostics.courseEmailSent,
     optedOut:payload.diagnostics.optedOut,
     eligibleToSchedule:payload.diagnostics.eligibleToSchedule,
    });
   }else setDiagnostics(null);
   setError('');
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not load email follow-ups.');}
  finally{setLoading(false);setRefreshing(false);}
 },[]);
 useEffect(()=>{
  void refresh();
  const interval=window.setInterval(()=>void refresh(),30000);
  return ()=>window.clearInterval(interval);
 },[refresh]);
 const spreadsheetHeaders=['Student','Email','Follow-up 1 status','Follow-up 1 scheduled','Follow-up 1 sent','Follow-up 2 status','Follow-up 2 scheduled','Follow-up 2 sent','Follow-up 3 status','Follow-up 3 scheduled','Follow-up 3 sent'];
 const spreadsheetRows=useMemo(()=>{
  const rows=new Map<string,{id:string;cells:string[]}>();
  const blankFollowups=()=>Array.from({length:3},()=>['Not scheduled','—','—']).flat();
  for(const lead of leads)rows.set(lead.id,{id:lead.id,cells:[lead.full_name,lead.email_address||'',...blankFollowups()]});
  for(const item of followups){
   let row=rows.get(item.student_lead_id);
   if(!row){
    row={id:item.student_lead_id,cells:[item.lead?.full_name||'Lead no longer available',item.lead?.email_address||'',...blankFollowups()]};
    rows.set(item.student_lead_id,row);
   }
   if(!Number.isInteger(item.step)||item.step<1||item.step>3)continue;
   const offset=2+(item.step-1)*3;
   row.cells[offset]=item.status;
   row.cells[offset+1]=formatDateTime(item.due_at);
   row.cells[offset+2]=formatDateTime(item.sent_at);
  }
  return Array.from(rows.values());
 },[followups,leads]);
 const activityFollowups=useMemo(()=>{
  const rows=activityDate
   ?followups.filter(item=>dateKey(followupActivityTimestamp(item))===activityDate)
   :followups;
  return [...rows].sort((a,b)=>Date.parse(followupActivityTimestamp(b))-Date.parse(followupActivityTimestamp(a)));
 },[activityDate,followups]);
 const downloadExcel=async()=>{
  setExcelError('');
  setExcelDownloading(true);
  try{
   const {default:ExcelJS}=await import('exceljs');
   const workbook=new ExcelJS.Workbook();
   workbook.creator='KnowX CRM';
   workbook.created=new Date();
   const worksheet=workbook.addWorksheet('Email follow-ups',{
    views:[{state:'frozen',ySplit:1,xSplit:0}],
   });
   worksheet.autoFilter={from:{row:1,column:1},to:{row:spreadsheetRows.length+1,column:spreadsheetHeaders.length}};
   worksheet.columns=spreadsheetHeaders.map((header,index)=>({
    header,
    key:`column${index}`,
    width:index===0?28:index===1?36:20,
   }));
   worksheet.addRows(spreadsheetRows.map(row=>row.cells));
   worksheet.getRow(1).height=28;
   worksheet.getRow(1).eachCell(cell=>{
    cell.font={bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF217346'}};
    cell.alignment={vertical:'middle',wrapText:true};
    cell.border={bottom:{style:'thin',color:{argb:'FF165A36'}}};
   });
   for(let row=2;row<=worksheet.rowCount;row++){
    worksheet.getRow(row).eachCell(cell=>{
     cell.alignment={vertical:'top',wrapText:true};
     cell.border={bottom:{style:'hair',color:{argb:'FFD9E2D9'}}};
    });
   }
   const buffer=await workbook.xlsx.writeBuffer();
   const blob=new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
   const url=window.URL.createObjectURL(blob);
   const link=document.createElement('a');
   link.href=url;
   link.download='knowx-crm-followups.xlsx';
   link.click();
   window.setTimeout(()=>window.URL.revokeObjectURL(url),1000);
  }catch(reason){
   setExcelError(reason instanceof Error?`Could not create the Excel file: ${reason.message}`:'Could not create the Excel file.');
  }finally{
   setExcelDownloading(false);
  }
 };
 const sent=activityFollowups.filter(item=>item.status==='sent').length;
 const queued=activityFollowups.filter(item=>item.status==='pending'||item.status==='sending').length;
 const failed=activityFollowups.filter(item=>item.status==='failed').length;
 const isFollowupStatus=(value:string):value is EmailFollowup['status']=>['pending','sending','sent','failed','cancelled'].includes(value);
 const statusStyle:Record<EmailFollowup['status'],string>={
  pending:'border-amber-200 bg-amber-50 text-amber-800',
  sending:'border-sky-200 bg-sky-50 text-sky-800',
  sent:'border-emerald-200 bg-emerald-50 text-emerald-800',
  failed:'border-red-200 bg-red-50 text-red-700',
  cancelled:'border-line bg-slate-50 text-slate-600',
 };
 const spreadsheetTable=spreadsheetRows.length?<div className="flex min-h-0 flex-1 flex-col bg-white text-slate-800">
  <div className="flex items-center gap-3 border-b border-slate-300 bg-slate-100 px-3 py-2 text-xs text-slate-600"><span className="rounded border border-slate-300 bg-white px-3 py-1 font-mono">A1</span><span className="font-semibold italic text-green-700">fx</span><span className="truncate">KnowX CRM email follow-ups</span></div>
  <div className="min-h-0 flex-1 overflow-auto">
   <table className="w-full min-w-[1000px] border-separate border-spacing-0 text-left text-xs">
    <thead className="sticky top-0 z-20"><tr><th className="sticky left-0 z-30 w-12 border-b border-r border-slate-300 bg-slate-100 px-2 py-2"></th>{spreadsheetHeaders.map((_,index)=>{let column=index+1;let label='';while(column){column--;label=String.fromCharCode(65+column%26)+label;column=Math.floor(column/26)}return <th key={label} className="min-w-[140px] border-b border-r border-slate-300 bg-slate-100 px-3 py-2 text-center font-medium text-slate-600">{label}</th>})}</tr></thead>
    <tbody>
     <tr><th className="sticky left-0 z-10 border-b border-r border-slate-300 bg-slate-100 px-2 py-2 text-center font-normal text-slate-500">1</th>{spreadsheetHeaders.map((header,index)=><th key={`header-${index}`} className="border-b border-r border-slate-300 bg-[#e2f0d9] px-3 py-2 text-left font-semibold text-slate-800">{header}</th>)}</tr>
     {spreadsheetRows.map((row,rowIndex)=><tr key={row.id} className="hover:bg-blue-50"><th className="sticky left-0 z-10 border-b border-r border-slate-300 bg-slate-100 px-2 py-2 text-center font-normal text-slate-500">{rowIndex+2}</th>{row.cells.map((cell,index)=><td key={`${row.id}-${index}`} className="min-w-[160px] border-b border-r border-slate-200 bg-white px-3 py-2 align-top">
      {index>1&&isFollowupStatus(cell)?<span className={`rounded-full border px-2 py-1 ${statusStyle[cell]}`}>{cell[0].toUpperCase()+cell.slice(1)}</span>:cell}
     </td>)}
     </tr>)}
    </tbody>
   </table>
  </div>
  <div className="flex items-center gap-2 border-t border-slate-300 bg-slate-100 px-4 py-2 text-xs text-slate-600"><span className="border-b-2 border-green-700 bg-white px-3 py-1 font-medium text-green-800">Email follow-ups</span><span className="ml-auto">{spreadsheetRows.length} rows</span></div>
 </div>:<div className="p-6 text-sm text-mute">No lead or follow-up rows are available to show yet.</div>;
 return <div className="h-full overflow-y-auto p-6 space-y-6">
  <header className="flex flex-wrap items-end justify-between gap-4">
   <div><p className="text-sm text-mute">N8N email automation</p><h1 className="mt-1 font-display text-3xl font-bold">Email follow-ups</h1><p className="mt-1 text-sm text-mute">AI-generated email content and delivery status, refreshed automatically.</p></div>
   <div className="flex gap-2"><button onClick={()=>void refresh()} disabled={refreshing} className="rounded-xl border border-line px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-50">{refreshing?'Refreshing…':'Refresh'}</button><div className="relative" onBlur={event=>{const target=event.relatedTarget;if(!(target instanceof Node)||!event.currentTarget.contains(target))setExcelOptionsOpen(false)}} onKeyDown={event=>{if(event.key==='Escape')setExcelOptionsOpen(false)}}>
    <button onClick={()=>setExcelOptionsOpen(open=>!open)} aria-haspopup="menu" aria-expanded={excelOptionsOpen} className="rounded-xl bg-web px-3 py-2 text-sm font-semibold text-ink">Excel options</button>
    {excelOptionsOpen&&<div role="menu" className="absolute right-0 z-20 mt-2 w-56 rounded-xl border border-line bg-pane p-1 shadow-xl">
     <button role="menuitem" onClick={()=>{setExcelOptionsOpen(false);void downloadExcel()}} disabled={!spreadsheetRows.length||excelDownloading} className="w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50">{excelDownloading?'Preparing Excel…':'Download Excel sheet (.xlsx)'}</button>
     <button role="menuitem" onClick={()=>{setExcelOptionsOpen(false);setExcelViewOpen(true)}} className="w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-white/5">View Excel in CRM</button>
    </div>}
   </div></div>
  </header>
   {excelError&&<div role="alert" className="rounded-xl border border-red-400/25 bg-red-400/5 px-4 py-3 text-sm text-red-200">{excelError}</div>}
  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
   {[['Scheduled',queued],['Sent',sent],['Failed',failed]].map(([label,count])=><div key={String(label)} className="glass rounded-2xl border border-line p-4"><div className="text-xs text-mute">{label}</div><div className="mt-2 font-display text-2xl font-bold">{count}</div></div>)}
  </div>
  <section className="glass rounded-2xl border border-line p-5">
   <h2 className="font-display font-bold">Automation schedule</h2>
   <p className="mt-2 text-sm text-mute">Three follow-up emails are generated by AI and scheduled 1, 2, and 3 minutes after the course email. n8n checks the queue every minute. Students can opt out using the link in each email.</p>
  </section>
  <section className="glass rounded-2xl border border-line p-5">
   <div className="flex flex-wrap items-end justify-between gap-4">
    <div><h2 className="font-display font-bold">Follow-up email activity</h2><p className="mt-1 text-sm text-mute">Filter by sent time, scheduled time for pending emails, or latest status update.</p></div>
    <label className="flex items-center gap-2 text-sm text-mute">Activity date
     <input type="date" value={activityDate} onChange={event=>setActivityDate(event.target.value)} className="rounded-lg border border-line bg-pane px-3 py-2 text-slate-800"/>
     {activityDate&&<button type="button" onClick={()=>setActivityDate('')} className="rounded-lg border border-line px-3 py-2 text-slate-600 hover:bg-white/5">Clear</button>}
    </label>
   </div>
   <p className="mt-4 text-sm text-mute">{activityFollowups.length} follow-up email{activityFollowups.length===1?'':'s'}{activityDate?` on ${new Date(`${activityDate}T00:00:00`).toLocaleDateString('en-IN')}`:' across all dates'}</p>
   <div className="mt-3 overflow-x-auto rounded-xl border border-line">
    <table className="w-full min-w-[1050px] text-left text-sm">
     <thead className="bg-white/5 text-xs uppercase tracking-wide text-mute"><tr>{['Student','Email','Follow-up','Status','Scheduled date & time','Sent date & time','Last updated'].map(header=><th key={header} className="px-3 py-3 font-medium">{header}</th>)}</tr></thead>
     <tbody>{activityFollowups.length?activityFollowups.map(item=><tr key={item.id} className="border-t border-line/70">
      <td className="px-3 py-3 font-medium">{item.lead?.full_name||'Lead no longer available'}</td>
      <td className="px-3 py-3">{item.lead?.email_address||'—'}</td>
      <td className="px-3 py-3">{item.ai_subject||`Follow-up ${item.step+1}`}</td>
      <td className="px-3 py-3">{item.status}</td>
      <td className="px-3 py-3 whitespace-nowrap">{formatDateTime(item.due_at)}</td>
      <td className="px-3 py-3 whitespace-nowrap">{formatDateTime(item.sent_at)}</td>
      <td className="px-3 py-3 whitespace-nowrap">{formatDateTime(item.updated_at)}</td>
     </tr>):<tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-mute">{activityDate?'No follow-up emails found for this date.':'No follow-up email activity is available yet.'}</td></tr>}</tbody>
    </table>
   </div>
  </section>
  {error&&<div role="alert" className="rounded-xl border border-red-400/25 bg-red-400/5 px-4 py-3 text-sm text-red-200">{error}</div>}
  {!spreadsheetRows.length&&<section className="glass space-y-2 rounded-2xl border border-line p-6 text-sm text-mute">
   <p>No leads or follow-ups to show yet.</p>
   {diagnostics&&<p>Queue check: {diagnostics.totalLeads} total lead{diagnostics.totalLeads===1?'':'s'}, {diagnostics.courseEmailSent} course email{diagnostics.courseEmailSent===1?'':'s'} sent, {diagnostics.optedOut} opted out, {diagnostics.eligibleToSchedule} eligible for follow-ups. {diagnostics.n8nLeads} lead{diagnostics.n8nLeads===1?'':'s'} use n8n for their initial email.</p>}
   <p>Follow-ups are automatically queued for any student lead after the course-details email is marked sent. Leads can opt out using the link in the email.</p>
   {diagnostics&&diagnostics.totalLeads===0&&<p>No leads were found in the Supabase project configured for this CRM. Check that the website form and CRM use the same Supabase project.</p>}
   {diagnostics&&diagnostics.eligibleToSchedule>0&&<p>Eligible leads have no queue rows. Confirm the follow-up SQL setup was applied once and the CRM worker workflow is active. You do not need to rerun SQL for each lead.</p>}
  </section>}
  {excelViewOpen&&<div role="dialog" aria-modal="true" aria-labelledby="excel-view-title" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-2 sm:p-4" onMouseDown={event=>{if(event.target===event.currentTarget)setExcelViewOpen(false)}}><section className="glass flex h-[94vh] w-full max-w-[98vw] flex-col overflow-hidden rounded-2xl border border-line">
   <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-4"><div><h2 id="excel-view-title" className="font-display text-lg font-bold">Email follow-ups — spreadsheet</h2><p className="mt-1 text-sm text-mute">{spreadsheetRows.length} rows · Live CRM data · Read-only view</p></div><div className="flex gap-2"><button onClick={()=>void downloadExcel()} disabled={!spreadsheetRows.length||excelDownloading} className="rounded-xl border border-line px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-50">{excelDownloading?'Preparing…':'Download .xlsx'}</button><button onClick={()=>setExcelViewOpen(false)} aria-label="Close Excel view" className="rounded-xl border border-line px-3 py-2 text-sm hover:bg-white/5">Close</button></div></header>
   {loading?<p className="p-6 text-sm text-mute">Loading spreadsheet…</p>:spreadsheetTable}
  </section></div>}
 </div>
}

export default function App() {
 const [contacts,setContacts] = useState<Contact[]>([]); const [view,setView] = useState<View>('dashboard'); const [selected,setSelected] = useState<number|string|null>(null); const [mobileOpen,setMobileOpen] = useState(false); const [filter,setFilter] = useState<'all'|Channel>('all'); const [query,setQuery] = useState(''); const [replyChannel,setReplyChannel] = useState<Channel>(WHATSAPP_ENABLED?'wa':'em'); const [toast,setToast] = useState(''); const [leadLoadError,setLeadLoadError] = useState(''); const [gmailSyncNotice,setGmailSyncNotice] = useState(''); const [loginAuditError,setLoginAuditError] = useState(''); const [loginEvents,setLoginEvents] = useState<LoginActivityEvent[]>([]); const [canViewLoginActivity,setCanViewLoginActivity] = useState(false); const [session,setSession] = useState(!LIVE); const [loading,setLoading] = useState(LIVE); const leadError=useRef(''); const gmailSyncError=useRef('');
 const [enrollmentUpdating,setEnrollmentUpdating]=useState<string|null>(null);
 const [preparedDraft,setPreparedDraft] = useState<PreparedDraft|null>(null);
 const showToast = useCallback((s:string) => { setToast(s); window.setTimeout(() => setToast(''),2200); },[]); const contact = contacts.find(c => c.id === selected) || contacts[0];
 const signOut=async()=>{if(!sb)return;try{const {error}=await sb.auth.signOut();if(error)throw error;}catch(error){showToast(error instanceof Error?error.message:'Could not sign out.');}};
 const loadLoginActivity=useCallback(async()=>{
  const response=await apiFetch('/api/crm/login-activity');
  const payload:unknown=await response.json().catch(()=>null);
  if(response.status===403){setCanViewLoginActivity(false);setLoginEvents([]);return;}
  if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not load login activity (${response.status}).`);
  if(!isRecord(payload)||!Array.isArray(payload.events))throw new Error('The login activity API returned an unexpected response.');
  const events=payload.events.filter((item):item is LoginActivityEvent=>isRecord(item)&&typeof item.id==='string'&&typeof item.email==='string'&&typeof item.signed_in_at==='string');
  if(events.length!==payload.events.length)throw new Error('The login activity API returned an invalid event.');
  setCanViewLoginActivity(true);
  setLoginEvents(events);
 },[]);
 const recordSuccessfulSignIn=useCallback(async()=>{
  try{
   const response=await apiFetch('/api/crm/login-activity',{method:'POST'});
   const payload:unknown=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not record sign-in (${response.status}).`);
   await loadLoginActivity();
  }catch(error){setLoginAuditError(error instanceof Error?error.message:'Could not record CRM sign-in.');}
 },[loadLoginActivity]);
 const updateEnrollment=async(contactKey:string,isEnrolled:boolean)=>{
  const match=/^student:([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(contactKey);
  if(!match){showToast('Only website student leads can be marked enrolled.');return;}
  setEnrollmentUpdating(contactKey);
  try{
   const response=await apiFetch('/api/crm/leads/enrollment',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({leadId:match[1],isEnrolled})});
   const payload:unknown=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not update enrollment (${response.status}).`);
   if(!isRecord(payload)||payload.leadId!==match[1]||payload.isEnrolled!==isEnrolled)throw new Error('The enrollment API returned an unexpected response.');
   setContacts(current=>current.map(item=>{
    if(item.id!==contactKey)return item;
    const tags=item.tags.filter(tag=>tag!=='Applicant'&&tag!=='Confirmed student');
    tags.push(isEnrolled?'Confirmed student':'Applicant');
    return {...item,isEnrolled,tags};
   }));
   showToast(isEnrolled?'Lead marked as enrolled.':'Enrollment status removed.');
  }catch(error){showToast(error instanceof Error?error.message:'Could not update enrollment.');}
  finally{setEnrollmentUpdating(null);}
 };
 useEffect(()=>{
  if(contacts.length&&!contacts.some(item=>item.id===selected))setSelected(contacts[0].id);
  else if(!contacts.length&&selected!==null)setSelected(null);
 },[contacts,selected]);
 const load = useCallback(async () => { if (!sb) return; const [a,b] = await Promise.all([sb.from('contacts').select('*'),sb.from('messages').select('*').order('created_at')]); if(a.error||b.error){showToast((a.error||b.error)!.message);setContacts([]);setLoading(false);return;} const by: Record<string,Message[]>={}; (b.data||[]).forEach((x:any)=>(by[x.contact_id] ||= []).push({d:x.direction,ch:x.channel,t:x.body,subject:x.subject||undefined,m:new Date(x.created_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}),ts:x.created_at}));  const rows=(a.data||[]).map((c:any)=>({id:c.id,contactId:String(c.id),name:c.name,co:c.company||'—',area:c.area||'—',phone:c.phone||'—',email:c.email||'—',isEnrolled:Array.isArray(c.tags)&&c.tags.includes('Confirmed student'),stage:c.stage,val:Number(c.value),own:c.owner||'Unassigned',tags:c.tags||[],unread:c.unread,ts:c.created_at,msgs:by[c.id]||[]})); setContacts(rows); setLoading(false); },[showToast]);
 useEffect(()=>{ if(!LIVE){setLoading(false);return;} if(session)void load(); },[LIVE,load,session]);
 useEffect(()=>{
   if(!LIVE)return;
   let active=true;
   const {data:{subscription}}=sb!.auth.onAuthStateChange((event,nextSession)=>{
     const signedIn=Boolean(nextSession);
     setSession(signedIn);
     if(event==='SIGNED_OUT'){setContacts([]);setLoading(false);}
     if(event==='SIGNED_IN')window.setTimeout(()=>void recordSuccessfulSignIn(),0);
   });
   void sb!.auth.getSession().then(({data,error})=>{
     if(!active)return;
     if(error)showToast(error.message);
     const signedIn=Boolean(data.session);
     setSession(signedIn);
     setLoading(false);
   }).catch(error=>{
     if(!active)return;
     showToast(error instanceof Error?error.message:'Could not check Supabase session.');
     setLoading(false);
   });
   return ()=>{active=false;subscription.unsubscribe();};
 },[recordSuccessfulSignIn,showToast]);
 useEffect(()=>{
  if(!LIVE||!session){setCanViewLoginActivity(false);setLoginEvents([]);return;}
  void loadLoginActivity().catch(error=>setLoginAuditError(error instanceof Error?error.message:'Could not load login activity.'));
 },[LIVE,loadLoginActivity,session]);
 useEffect(()=>{
  if(view!=='loginActivity'||!canViewLoginActivity)return;
  const refresh=window.setInterval(()=>void loadLoginActivity().catch(error=>setLoginAuditError(error instanceof Error?error.message:'Could not refresh login activity.')),30000);
  return()=>window.clearInterval(refresh);
 },[canViewLoginActivity,loadLoginActivity,view]);
 useEffect(()=>{ if(!LIVE||!session)return; const ch=sb!.channel('crm').on('postgres_changes',{event:'*',schema:'public'},()=>load()).subscribe(); return ()=>{ void sb!.removeChannel(ch).catch(error=>console.warn('Realtime cleanup failed:',error)); }; },[load,session]);
 useEffect(()=>{
  if(!LIVE)return;
  let active=true;
  const loadLeads=async()=>{
   try{
    const response=await apiFetch('/api/crm/leads');
    const payload:unknown=await response.json().catch(()=>null);
    if(!response.ok){
     const message=isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not load student leads (${response.status}).`;
     throw new Error(message);
    }
    if(!isRecord(payload)||!Array.isArray(payload.leads))throw new Error('The local CRM API returned an unexpected response.');
    const rawLeads=payload.leads.filter(isStudentLeadRow);
    if(rawLeads.length!==payload.leads.length)throw new Error('Supabase returned student leads with an unexpected shape.');
    const warning=typeof payload.warning==='string'?payload.warning:'';
    const leadRows:Contact[]=rawLeads.map(s=>{
     const savedMessages=(s.messages||[]).map(message=>({d:message.direction,ch:message.channel,t:message.body,subject:message.subject||undefined,m:new Date(message.created_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}),ts:message.created_at}));
     return {id:`student:${s.id}`,contactId:s.contact_id,name:s.full_name,co:`${s.college_university} · ${s.whatsapp_number} · ${s.engineering_branch} · ${s.duration}`,area:'Bengaluru',phone:s.whatsapp_number,email:s.email_address||'Not provided',branch:s.engineering_branch,duration:s.duration,isEnrolled:s.is_enrolled||false,stage:0,val:0,own:'Unassigned',tags:s.is_enrolled?['Website application','Confirmed student','Internship']:['Website application','Applicant','Internship'],unread:s.unread_count||0,msgs:[{d:'in',ch:'web',t:`Internship application. Branch: ${s.engineering_branch}. Duration: ${s.duration}.`,m:s.submitted_at?new Date(s.submitted_at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'}):'—',ts:s.submitted_at},...savedMessages]};
    });
    if(!active)return;
    leadError.current=warning;
    setLeadLoadError(warning);
    setContacts(current=>{
     const stableLeads=leadRows;
     const crmRows=current.filter(contact=>!String(contact.id).startsWith('student:'));
     return [...stableLeads.filter(lead=>!crmRows.some(contact=>contact.phone===lead.phone)),...crmRows];
    });
   }catch(error){
    const message=error instanceof Error?error.message:'Could not load student leads.';
    if(active&&leadError.current!==message){leadError.current=message;setLeadLoadError(message);}
   }
  };
  void loadLeads();
  const poll=window.setInterval(()=>void loadLeads(),5000);
  return ()=>{active=false;window.clearInterval(poll);};
 },[session,showToast]);
 useEffect(()=>{
  if(!LIVE||!import.meta.env.DEV)return;
  let active=true;
  let running=false;
  const syncGmail=async()=>{
   if(running)return;
   running=true;
   try{
    const response=await apiFetch('/api/crm/gmail/sync',{method:'POST'});
    const payload:unknown=await response.json().catch(()=>null);
    if(!response.ok){
     const message=isRecord(payload)&&typeof payload.error==='string'?payload.error:`Gmail reply sync failed (${response.status}).`;
     throw new Error(message);
    }
    gmailSyncError.current='';
    setGmailSyncNotice('');
   }catch(error){
    const message=error instanceof Error?error.message:'Gmail reply sync failed.';
    if(active&&gmailSyncError.current!==message){gmailSyncError.current=message;setGmailSyncNotice(`Gmail reply sync: ${message}`);showToast(`Gmail reply sync: ${message}`);}
   }finally{running=false;}
  };
  void syncGmail();
  const interval=window.setInterval(()=>void syncGmail(),30000);
  return ()=>{active=false;window.clearInterval(interval);};
 },[LIVE,showToast]);
 const update = (fn:(xs:Contact[])=>Contact[]) => setContacts(fn); const choose=(id:number|string)=>{const target=contacts.find(c=>c.id===id);setSelected(id);setMobileOpen(true);update(xs=>xs.map(c=>c.id===id?{...c,unread:0}:c));if(!LIVE||!target)return;const studentLeadId=typeof id==='string'?/^student:([0-9a-f-]{36})$/i.exec(id)?.[1]:undefined;void apiFetch('/api/crm/inbox/mark-read',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:studentLeadId?'student_lead':'contact',id:studentLeadId||target.contactId||String(id)})}).then(async response=>{if(!response.ok){const payload:unknown=await response.json().catch(()=>null);throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Could not mark conversation read (${response.status}).`);}}).catch(error=>showToast(error instanceof Error?error.message:'Could not mark conversation read.'));};
 const send = async (text:string,subject:string):Promise<boolean> => {
  if(!contact||!text.trim())return false;
  if(replyChannel==='web'){showToast('Website is an inbound-only channel. Choose Email.');return false;}
  if(replyChannel==='wa'&&!WHATSAPP_ENABLED){showToast('WhatsApp messaging is disabled.');return false;}
  try{
   const response=await apiFetch('/api/crm/send-message',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contactId:contact.contactId||contact.id,channel:replyChannel,text:text.trim(),subject})});
   const payload:unknown=await response.json().catch(()=>null);
   if(!response.ok)throw new Error(isRecord(payload)&&typeof payload.error==='string'?payload.error:`Message delivery failed (${response.status}).`);
   if(!isRecord(payload)||payload.sent!==true)throw new Error('The local messaging API returned an unexpected response.');
   update(xs=>xs.map(c=>c.id===contact.id?{...c,msgs:[...c.msgs,{d:'out',ch:replyChannel,t:text.trim(),subject:replyChannel==='em'?subject:undefined,m:time(),ts:new Date().toISOString()}]}:c));
   showToast(typeof payload.warning==='string'?payload.warning:`Message sent via ${CHANNELS[replyChannel].name}.`);
   return true;
  }catch(error){showToast(error instanceof Error?error.message:'Message delivery failed.');return false;}
 };
 if(LIVE&&loading&&!session)return <div className="grid min-h-screen place-items-center bg-slate-50 text-slate-600">Checking team session…</div>;
 if(LIVE&&!session)return <SignInGate/>;
 return <><ErrorBanner text={leadLoadError} dismiss={()=>setLeadLoadError('')}/><ErrorBanner text={gmailSyncNotice} dismiss={()=>{gmailSyncError.current='';setGmailSyncNotice('')}}/><ErrorBanner text={loginAuditError} dismiss={()=>setLoginAuditError('')}/><div className="crm-shell flex h-full min-h-0"><Nav view={view} setView={v=>{setView(v);setMobileOpen(false)}} unread={contacts.reduce((a,c)=>a+c.unread,0)} showLoginActivity={canViewLoginActivity}/><div className="flex min-w-0 flex-1 flex-col"><TopBar query={query} setQuery={setQuery} unread={contacts.reduce((a,c)=>a+c.unread,0)} onSearch={()=>setView('inbox')} onSignOut={signOut}/><main className="min-h-0 flex-1 overflow-hidden">{loading?<div className="grid h-full place-items-center text-mute">Loading CRM…</div>:<>{view==='dashboard'&&<Dashboard contacts={contacts} setView={setView} onOpenLead={id=>{choose(id);setView('inbox')}}/>} {view==='inbox'&&<Inbox contacts={contacts} selected={contact} select={choose} mobileOpen={mobileOpen} setMobileOpen={setMobileOpen} filter={filter} setFilter={setFilter} query={query} setQuery={setQuery} replyChannel={replyChannel} setReplyChannel={setReplyChannel} send={send} update={update} live={LIVE&&session} preparedDraft={preparedDraft} onDraftApplied={()=>setPreparedDraft(null)}/>} {view==='contacts'&&<Contacts contacts={contacts} select={id=>{choose(id);setView('inbox')}} onEnrollmentChange={updateEnrollment} enrollmentUpdating={enrollmentUpdating}/>} {view==='confirmedStudents'&&<ConfirmedStudents contacts={contacts} select={id=>{choose(id);setView('inbox')}}/>} {view==='analytics'&&<Analytics live={LIVE}/>} {view==='knowledge'&&<KnowledgeBase canAccess={LIVE}/>} {view==='followUpAgent'&&<FollowUpAgent contacts={contacts} whatsappEnabled={WHATSAPP_ENABLED} onOpen={(id,draft)=>{setPreparedDraft({contactId:id,...draft});setReplyChannel(draft.channel);choose(id);setView('inbox')}}/>} {view==='emailFollowups'&&<EmailFollowups/>}{view==='loginActivity'&&canViewLoginActivity&&<LoginActivity events={loginEvents}/>}</>}</main></div></div><Toast text={toast}/></>;
}

function TopBar({query,setQuery,unread,onSearch,onSignOut}:{query:string;setQuery:(value:string)=>void;unread:number;onSearch:()=>void;onSignOut:()=>void}) {
 return <header className="z-10 flex h-[68px] shrink-0 items-center justify-between gap-4 border-b border-line bg-white px-4 sm:px-6">
  <form onSubmit={event=>{event.preventDefault();onSearch()}} className="flex w-full max-w-2xl items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 transition focus-within:border-violet-300 focus-within:bg-white focus-within:ring-4 focus-within:ring-violet-100">
   <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4 shrink-0 text-slate-400"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4 4"/></svg>
   <input value={query} onChange={event=>setQuery(event.target.value)} aria-label="Search leads and messages" placeholder="Search leads, messages, or contacts…" className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400"/>
   <button type="submit" className="hidden rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-500 sm:block">Search</button>
  </form>
  <div className="flex shrink-0 items-center gap-3 sm:gap-5">
   <button type="button" onClick={onSearch} aria-label={`${unread} unread messages`} className="relative grid h-9 w-9 place-items-center rounded-xl text-slate-500 transition hover:bg-slate-100"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-5 w-5"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>{unread>0&&<span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white">{unread>9?'9+':unread}</span>}</button>
   <div className="flex items-center gap-2 border-l border-line pl-3 sm:pl-5"><span className="grid h-9 w-9 place-items-center rounded-full bg-indigo-950 text-sm font-bold text-white">K</span><span className="hidden text-sm font-semibold text-slate-700 sm:block">KnowX Team</span><button type="button" onClick={()=>void onSignOut()} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">Sign out</button></div>
  </div>
 </header>;
}

function NavGlyph({name}:{name:string}) {
 const attributes = {fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const};
 const icon = name === 'overview'
  ? <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></>
  : name === 'inbox'
   ? <><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/><path d="M4 15h5l1.5 2h3L15 15h5"/></>
   : name === 'leads'
    ? <><circle cx="9" cy="8" r="3"/><path d="M3.5 19v-1.5a5.5 5.5 0 0 1 11 0V19z"/><path d="M16 5.5a3 3 0 0 1 0 5.8M18 14a4.5 4.5 0 0 1 2.5 4v1"/></>
    : name === 'confirmed'
     ? <><circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16.5 9"/></>
     : name === 'analytics'
      ? <><path d="M4 19V5M4 19h17"/><path d="m7 15 4-4 3 2 5-6"/><circle cx="7" cy="15" r=".7"/><circle cx="11" cy="11" r=".7"/><circle cx="14" cy="13" r=".7"/><circle cx="19" cy="7" r=".7"/></>
      : name === 'assistant'
       ? <><path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3z"/><path d="m19 14 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14z"/></>
       : name === 'followups'
        ? <><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/><path d="M8 16h4"/></>
        : name === 'activity'
         ? <><path d="M3 12h4l2-6 4 12 2-6h6"/><circle cx="12" cy="12" r="9"/></>
        : <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z"/><path d="M4 5.5V22M8 7h8M8 11h8"/></>;
 return <svg aria-hidden="true" viewBox="0 0 24 24" {...attributes} className="h-[18px] w-[18px]">{icon}</svg>;
}

function Nav({view,setView,unread,showLoginActivity}:{view:View;setView:(v:View)=>void;unread:number;showLoginActivity:boolean}) {
 const groups: {label:string;items:[View,string,string][]}[] = [
  {label:'WORKSPACE',items:[['dashboard','Overview','overview'],['inbox','Unified inbox','inbox'],['contacts','Leads & contacts','leads'],['confirmedStudents','Confirmed students','confirmed']]},
  {label:'TOOLS',items:[['analytics','Analytics','analytics'],['followUpAgent','AI assistant','assistant'],['emailFollowups','Email follow-ups','followups'],['knowledge','Knowledge Base','knowledge']]},
  ...(showLoginActivity?[{label:'ADMIN',items:[['loginActivity','Login activity','activity'] as [View,string,string]]}]:[]),
 ];
 return <nav className="flex w-[72px] shrink-0 flex-col bg-[#10172b] px-2 py-4 text-slate-200 md:w-56 md:px-4 lg:w-64">
  <div className="mb-8 flex items-center justify-center gap-3 px-1 md:justify-start">
   <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-indigo-400 to-violet-600 font-display text-2xl font-bold text-white shadow-lg shadow-violet-950/30">K</span>
   <span className="hidden min-w-0 md:block"><span className="block font-display text-base font-bold leading-tight text-white">KnowX AI</span><span className="text-xs text-slate-400">Business Assistant</span></span>
  </div>
  <div className="flex-1 space-y-6 overflow-y-auto">
   {groups.map(group=><div key={group.label}>
    <p className="mb-2 hidden px-3 text-[10px] font-bold tracking-[0.16em] text-slate-500 md:block">{group.label}</p>
    <div className="space-y-1">{group.items.map(([key,label,icon])=><button key={key} onClick={()=>setView(key)} aria-current={view===key?'page':undefined} title={label} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${view===key?'bg-violet-600 font-semibold text-white shadow-md shadow-violet-950/30':'text-slate-300 hover:bg-white/[0.07] hover:text-white'}`}>
     <span className="grid w-5 shrink-0 place-items-center"><NavGlyph name={icon}/></span><span className="hidden flex-1 text-left md:block">{label}</span>{key==='inbox'&&unread>0&&<span className="grid h-5 min-w-5 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{unread>99?'99+':unread}</span>}
    </button>)}</div>
   </div>)}
  </div>
  <div className="mt-5 hidden rounded-2xl border border-white/10 bg-gradient-to-br from-indigo-900/70 to-violet-900/50 p-4 md:block">
   <span className="text-lg text-amber-300">✦</span><p className="mt-2 text-sm font-semibold text-white">Your AI co-pilot</p><p className="mt-1 text-xs leading-5 text-slate-300">Turn conversations into thoughtful follow-ups.</p>
   <button onClick={()=>setView('followUpAgent')} className="mt-3 w-full rounded-lg bg-white/10 px-3 py-2 text-xs font-semibold text-white transition hover:bg-white/15">Explore assistant →</button>
  </div>
  <div className="mt-4 flex items-center justify-center gap-2 border-t border-white/10 pt-4 text-xs text-slate-400 md:justify-start md:px-2"><span className="h-2 w-2 rounded-full bg-emerald-400"/><span className="hidden md:inline">Workspace ready</span></div>
 </nav>;
}

function Inbox({contacts,selected,select,mobileOpen,setMobileOpen,filter,setFilter,query,setQuery,replyChannel,setReplyChannel,send,update,live,preparedDraft,onDraftApplied}:{contacts:Contact[];selected?:Contact;select:(id:number|string)=>void;mobileOpen:boolean;setMobileOpen:(v:boolean)=>void;filter:'all'|Channel;setFilter:(v:'all'|Channel)=>void;query:string;setQuery:(v:string)=>void;replyChannel:Channel;setReplyChannel:(v:Channel)=>void;send:(s:string,subject:string)=>Promise<boolean>;update:(fn:(xs:Contact[])=>Contact[])=>void;live:boolean;preparedDraft:PreparedDraft|null;onDraftApplied:()=>void}){
 const list=contacts.filter(c=>(filter==='all'||c.msgs.some(m=>m.ch===filter))&&(c.name+c.co).toLowerCase().includes(query.toLowerCase()));
 return <div className="flex h-full">
  <section className={`${mobileOpen?'hidden lg:flex':'flex'} w-full lg:w-80 shrink-0 flex-col border-r border-line`}>
   <div className="p-3 space-y-3">
    <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search people or companies" className="field"/>
    <div className="flex flex-wrap gap-1.5 text-xs">{(WHATSAPP_ENABLED?(['all','wa','em','web'] as const):(['all','em','web'] as const)).map(k=><button key={k} onClick={()=>setFilter(k)} className={`px-2.5 py-1 rounded-full border ${filter===k?'border-violet-200 bg-violet-50 text-violet-700':'border-line text-mute'}`}>{k==='all'?'All':CHANNELS[k].name}</button>)}</div>
   </div>
   <div className="overflow-y-auto flex-1">
    {list.length?list.map(c=>{const m=c.msgs[c.msgs.length-1];return <button key={c.id} onClick={()=>select(c.id)} className={`w-full text-left flex gap-3 px-3 py-3 border-b border-line/60 ${c.id===selected?.id?'bg-violet-50':'hover:bg-slate-50'}`}><div className="w-10 h-10 shrink-0 rounded-full bg-violet-100 text-violet-700 grid place-items-center text-sm font-semibold">{initials(c.name)}</div><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><span className="font-medium truncate flex-1">{c.name}</span><span className="text-[11px] text-mute">{m?.m}</span></div><div className="flex items-center gap-2 mt-0.5"><Badge ch={m?.ch||'web'}/><span className="text-sm text-mute truncate flex-1">{m?.subject||m?.t||'No messages yet'}</span>{c.unread>0&&<span aria-label={`${c.unread} unread messages`} className="min-w-5 rounded-full bg-web px-1.5 py-0.5 text-center text-[10px] font-semibold text-white">{c.unread}</span>}</div></div></button>}):<p className="px-4 py-8 text-center text-sm text-mute">No conversations yet.</p>}
   </div>
  </section>
  <section className={`${mobileOpen?'flex':'hidden lg:flex'} flex-1 min-w-0 flex-col`}>
   {selected?<Thread contact={selected} back={()=>setMobileOpen(false)} channel={replyChannel} setChannel={setReplyChannel} send={send} update={update} live={live} preparedDraft={preparedDraft} onDraftApplied={onDraftApplied}/>:<div className="h-full grid place-items-center p-6 text-center text-mute">Select a conversation to view its messages.</div>}
  </section>
  <aside className="hidden xl:block w-72 shrink-0 border-l border-line overflow-y-auto">
   {selected?<Detail contact={selected}/>:<div className="grid h-full place-items-center p-5 text-center text-sm text-mute">Lead details appear here.</div>}
  </aside>
 </div>
}

function Thread({contact,back,channel,setChannel,send,update,live,preparedDraft,onDraftApplied}:{contact:Contact;back:()=>void;channel:Channel;setChannel:(c:Channel)=>void;send:(s:string,subject:string)=>Promise<boolean>;update:(fn:(xs:Contact[])=>Contact[])=>void;live:boolean;preparedDraft:PreparedDraft|null;onDraftApplied:()=>void}){
 const [text,setText]=useState('');
 const [subject,setSubject]=useState('');
 const [sending,setSending]=useState(false);
 const messages=useMemo(()=>contact.msgs,[contact.msgs]);
 const end=useRef<HTMLDivElement>(null);
 useEffect(()=>{end.current?.scrollIntoView();},[messages]);
 useEffect(()=>{setText('');setSubject('');},[contact.id]);
 useEffect(()=>{
  if(!preparedDraft||preparedDraft.contactId!==contact.id)return;
  setText(preparedDraft.message);
  setSubject(preparedDraft.subject);
  setChannel(preparedDraft.channel);
  onDraftApplied();
 },[contact.id,preparedDraft,onDraftApplied,setChannel]);
 const submit=async()=>{
  if(sending||!text.trim())return;
  setSending(true);
  try{if(await send(text,subject)){setText('');setSubject('');}}finally{setSending(false);}
 };
 return <>
  <header className="flex items-center gap-3 px-4 py-3 border-b border-line"><button onClick={back} className="lg:hidden text-mute text-lg">←</button><div className="w-9 h-9 rounded-full bg-violet-100 text-violet-700 grid place-items-center text-sm font-semibold">{initials(contact.name)}</div><div className="min-w-0 flex-1"><div className="font-display font-bold truncate">{contact.name}</div></div><select value={contact.stage} onChange={async e=>{const stage=Number(e.target.value) as Stage;update(xs=>xs.map(c=>c.id===contact.id?{...c,stage}:c));if(live)await sb!.from('contacts').update({stage}).eq('id',contact.id)}} className="bg-pane border border-line rounded-lg text-xs px-2 py-1.5">{STAGES.map((s,i)=><option key={s} value={i}>{s}</option>)}</select></header>
  <div className="flex-1 overflow-y-auto p-4 space-y-3">{messages.map((m,i)=><div key={i} className={`flex ${m.d==='out'?'justify-end':''}`}><div className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-sm ${m.d==='out'?'bg-violet-100 text-violet-950 rounded-br-md':'bg-slate-100 rounded-bl-md'}`}>{m.subject&&<div className="mb-1 font-semibold">{m.subject}</div>}<div className="whitespace-pre-wrap">{m.t}</div><div className="flex items-center gap-1.5 mt-1 text-[11px] text-mute"><Badge ch={m.ch}/><span>{CHANNELS[m.ch].name} · {m.m}</span></div></div></div>)}<div ref={end}/></div>
  <div className="p-3 border-t border-line space-y-2">
   <div className="flex items-center gap-2">
    <div className="flex gap-1">{(WHATSAPP_ENABLED?(['wa','em'] as const):(['em'] as const)).map(k=><button key={k} onClick={()=>setChannel(k)} title={`Send via ${CHANNELS[k].name}`} className={`rounded-lg p-0.5 border ${channel===k?'border-white/50':'border-transparent opacity-50'}`}><Badge ch={k}/></button>)}</div>
    <span className="text-xs text-mute">{channel==='wa'?contact.phone:contact.email}</span>
   </div>
   {channel==='em'&&<input value={subject} onChange={e=>setSubject(e.target.value)} placeholder="Email subject" maxLength={200} className="field"/>}
   <div className="flex items-center gap-2"><textarea value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();void submit();}}} placeholder={`Message via ${CHANNELS[channel].name}`} maxLength={4096} rows={2} className="field flex-1 min-w-0 resize-y"/><button disabled={sending||!text.trim()||(channel==='em'&&!subject.trim())} onClick={()=>void submit()} className="rounded-xl bg-web text-ink font-semibold text-sm px-4 py-2 disabled:cursor-not-allowed disabled:opacity-50">{sending?'Sending…':'Send message'}</button></div>
  </div>
 </>
}
 function Detail({contact:c}:{contact:Contact}){const row=(a:string,b:string)=><div className="flex justify-between gap-3 py-2 border-b border-line/60 text-sm"><span className="text-mute">{a}</span><span className="text-right break-all">{b}</span></div>;const m=c.msgs.find(x=>x.ch==='web'&&x.t.startsWith('Internship application.'));const match=m?.t.match(/Branch: (.+)\. Duration: (.+)\./);return <div className="p-5"><div className="w-14 h-14 rounded-full bg-violet-100 text-violet-700 grid place-items-center text-lg font-display font-bold">{initials(c.name)}</div><div className="font-display font-bold text-lg mt-3">{c.name}</div><div className="mt-4">{row('College / university',c.co.split(' · ')[0])}{row('Email',c.email)}{row(WHATSAPP_ENABLED?'WhatsApp number':'Phone number',c.phone)}{row('Branch',match?.[1]||'—')}{row('Duration',match?.[2]||'—')}</div><div className="mt-4 flex flex-wrap gap-1.5">{c.tags.map(t=><span key={t} className="text-xs rounded-full border border-line px-2.5 py-1">{t}</span>)}</div></div>}

function Contacts({contacts,select,onEnrollmentChange,enrollmentUpdating}:{contacts:Contact[];select:(id:number|string)=>void;onEnrollmentChange:(id:string,isEnrolled:boolean)=>void;enrollmentUpdating:string|null}){
 const [dateFilter,setDateFilter]=useState('');
 const details=(c:Contact)=>({college:c.co.split(' · ')[0],phone:c.phone});
 const visibleContacts=dateFilter?contacts.filter(contact=>dateKey(leadDate(contact))===dateFilter):contacts;
 return <div className="h-full overflow-y-auto p-6">
  <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
   <div><h1 className="font-display font-bold text-2xl">Leads & contacts</h1><p className="text-sm text-mute">{dateFilter?`${visibleContacts.length} lead${visibleContacts.length===1?'':'s'} received on ${new Date(`${dateFilter}T00:00:00`).toLocaleDateString('en-IN')}`:`${contacts.length} website applications and channel enquiries`}{WHATSAPP_ENABLED&&'. WhatsApp enquiries are labeled separately from submitted applications.'}</p></div>
   <label className="flex items-center gap-2 text-sm text-mute">Lead date
    <input type="date" value={dateFilter} onChange={event=>setDateFilter(event.target.value)} className="rounded-lg border border-line bg-pane px-3 py-2 text-slate-800"/>
    {dateFilter&&<button type="button" onClick={()=>setDateFilter('')} className="rounded-lg border border-line px-3 py-2 text-slate-600 hover:bg-slate-50">Clear</button>}
   </label>
  </div>
  <div className="glass border border-line rounded-2xl overflow-x-auto">
   <table className="w-full text-sm min-w-[900px]">
    <thead className="text-mute text-left"><tr>{['Full name','College / university',WHATSAPP_ENABLED?'WhatsApp number':'Phone number','Lead received','Lead status'].map(header=><th key={header} className="p-3 font-medium">{header}</th>)}</tr></thead>
    <tbody>{visibleContacts.length?visibleContacts.map(contact=>{
     const detail=details(contact);
     const id=String(contact.id);
     const isStudentLead=id.startsWith('student:');
     return <tr key={contact.id} onClick={()=>select(contact.id)} className="border-t border-line/60 hover:bg-white/5 cursor-pointer">
      <td className="p-3 font-medium">{contact.name}</td>
      <td className="p-3 text-mute">{detail.college}</td>
      <td className="p-3">{detail.phone}</td>
      <td className="p-3 whitespace-nowrap">{formatDateTime(leadDate(contact))}</td>
      <td className="p-3" onClick={event=>event.stopPropagation()}>
       {isStudentLead?<label className="inline-flex cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" checked={contact.isEnrolled===true} disabled={enrollmentUpdating===id} onChange={event=>onEnrollmentChange(id,event.target.checked)} aria-label={`Mark ${contact.name} enrolled`} className="accent-emerald-400"/>
        <span>{enrollmentUpdating===id?'Saving…':contact.isEnrolled?'Enrolled':'Applicant'}</span>
       </label>:contact.tags.includes('Confirmed student')?<span className="font-medium text-emerald-700">Confirmed</span>:contact.tags.includes('Applicant')?<span className="font-medium text-violet-700">Applicant</span>:contact.tags.includes('WhatsApp lead')?<span className="font-medium text-blue-700">WhatsApp enquiry</span>:<span className="text-mute">Lead</span>}
      </td>
     </tr>
    }):<tr><td colSpan={5} className="border-t border-line/60 p-8 text-center text-sm text-mute">{dateFilter?'No leads were received on this date.':'No leads or contacts are available yet.'}</td></tr>}</tbody>
   </table>
  </div>
 </div>
}

function ConfirmedStudents({contacts,select}:{contacts:Contact[];select:(id:number|string)=>void}){
 const confirmed=contacts.filter(contact=>contact.isEnrolled===true||contact.tags.includes('Confirmed student'));
 return <div className="h-full overflow-y-auto p-6">
  <div className="mb-5"><h1 className="font-display font-bold text-2xl">Confirmed students</h1><p className="text-sm text-mute">{confirmed.length} student{confirmed.length===1?'':'s'} explicitly confirmed by message or team update</p></div>
  <div className="glass border border-line rounded-2xl overflow-x-auto">
   <table className="w-full text-sm min-w-[900px]">
    <thead className="text-mute text-left"><tr>{['Full name','College / university','Email',WHATSAPP_ENABLED?'WhatsApp number':'Phone number','Status'].map(header=><th key={header} className="p-3 font-medium">{header}</th>)}</tr></thead>
    <tbody>{confirmed.length?confirmed.map(contact=><tr key={contact.id} onClick={()=>select(contact.id)} className="border-t border-line/60 hover:bg-white/5 cursor-pointer">
     <td className="p-3 font-medium">{contact.name}</td>
     <td className="p-3 text-mute">{contact.co.split(' · ')[0]}</td>
     <td className="p-3">{contact.email}</td>
     <td className="p-3">{contact.phone}</td>
     <td className="p-3 text-emerald-300">Confirmed</td>
    </tr>):<tr><td colSpan={5} className="border-t border-line/60 p-8 text-center text-sm text-mute">Students appear here after they explicitly confirm joining or a team member marks a website applicant as enrolled.</td></tr>}</tbody>
   </table>
  </div>
 </div>
}

