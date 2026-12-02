import { ArrowRight, BellRing, Check, Info, MessageSquarePlus, Plus, Search, StickyNote, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, navigate, useActor, useDb, useDocumentTitle, useRun } from "../../app/core";
import type { Conversation, Db, InformationRequest, OfficerNote, OfficerTask, OwnerRef } from "../../domain/types";
import { formatDate, formatDateTime } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { liabilityStatus } from "../../services/payments";
import { cn } from "../../lib/utils";
import { caseLabel } from "../../services/assessment";
import { conversationsFor, startConversation, unreadIn } from "../../services/chat";
import { addDays, today } from "../../services/clock";
import { addPersonalNote, addTask, concerns, daysBetween, officerWork, removePersonalNote, removeTask, setTaskDone, stageOf, STAGE_LABEL, tasksOf, workItem, type Stage, type WorkItem } from "../../services/officerWork";
import { Button } from "../../shared/gmc/Button";
import { SelectField, TextArea, TextField } from "../../shared/gmc/Form";
import { EmptyState, Modal, StatusBadge, type StatusFamily } from "../../shared/gmc/Layout";
import { DataTable } from "../../shared/gmc/Table";
import { ConversationThread } from "../shared/Conversation";
import { ownerName, PageHeader, PaymentBadge, Section, Tabs, userName } from "../shared/ui";
import { ReminderDialog } from "./CasePage";

const STAGE_TONE: Record<Stage, StatusFamily> = { NEW: "neutral", TO_CHECK: "review", WAITING: "action", RESPONSE: "action", READY: "review", ASSESSED: "approved" };

export function StageBadge({ stage }: { stage: Stage }) {
  return <StatusBadge tone={STAGE_TONE[stage]}>{STAGE_LABEL[stage]}</StatusBadge>;
}

// ---------- Home ----------

const GUIDE_KEY = "gmca-v3:officer-guide-hidden";

function readGuideHidden() {
  try {
    // Collapsed by default; it opens only if the officer chose to keep it open.
    return localStorage.getItem(GUIDE_KEY) !== "0";
  } catch {
    return true;
  }
}

/** The officer's Home: what to do now, what is waiting on taxpayers, and their own to-dos and notes. */
export function MyWorkPage() {
  useDocumentTitle("Home");
  const db = useDb();
  const actor = useActor();
  const work = useMemo(() => officerWork(db, actor.id), [db, actor.id]);
  const [guideHidden, setGuideHidden] = useState(readGuideHidden);
  const count = (s: Stage[]) => work.now.filter((x) => s.includes(x.stage)).length;
  const first = actor.name.split(" ")[0];
  const hideGuide = (hidden: boolean) => {
    setGuideHidden(hidden);
    try {
      localStorage.setItem(GUIDE_KEY, hidden ? "1" : "0");
    } catch {
      /* the guide simply shows again next time */
    }
  };
  return (
    <>
      <PageHeader
        title="Home"
        lead={`${first}, ${work.now.length ? `${work.now.length} thing${work.now.length === 1 ? "" : "s"} need${work.now.length === 1 ? "s" : ""} you today` : "nothing needs you right now"}. ${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}.`}
        actions={guideHidden ? <Button variant="ghost" size="sm" onClick={() => hideGuide(false)}><Info /> How assessing works</Button> : undefined}
      />
      {!guideHidden ? <HowItWorks onHide={() => hideGuide(true)} /> : null}
      <nav aria-label="Your cases by stage" className="grid grid-cols-2 border border-line bg-surface lg:grid-cols-4">
        {[
          { label: "To check", value: count(["NEW", "TO_CHECK"]), to: "/gmca/queue?stage=TO_CHECK" },
          { label: "Answers to review", value: count(["RESPONSE"]), to: "/gmca/queue?stage=RESPONSE" },
          { label: "Ready to assess", value: count(["READY"]), to: "/gmca/queue?stage=READY" },
          { label: "Waiting on taxpayers", value: work.waiting.length + work.now.filter((x) => x.stage === "WAITING").length, to: "/gmca/requests" }
        ].map((c, i) => (
          <Link key={c.label} to={c.to} className={cn("grid gap-1 px-5 py-4 hover:bg-brand-50", i % 2 === 1 && "border-l border-line-soft", i >= 2 && "border-t border-line-soft lg:border-t-0", i === 2 && "lg:border-l")}>
            <span className="text-[13px] text-muted">{c.label}</span>
            <span className="num font-serif text-[1.75rem] leading-tight">{c.value}</span>
          </Link>
        ))}
      </nav>
      <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-10">
          <Section title="To do now" description="Most urgent first: late answers and responses, then cases ready to assess, then checking.">
            {work.now.length ? <WorkList items={work.now} /> : <EmptyState icon={Check} title="You're up to date">New returns from your organizations come to you when they are submitted.</EmptyState>}
          </Section>
          <Section title="Waiting on taxpayers" description="Requests you sent that are not due yet." actions={<Link to="/gmca/requests" className="text-sm text-brand-ink underline-offset-4 hover:underline">All follow-ups</Link>}>
            {work.waiting.length ? <WorkList items={work.waiting} /> : <p className="border border-line bg-surface px-5 py-4 text-sm text-muted">No requests waiting.</p>}
          </Section>
          <p className="text-sm text-muted">You issued {work.assessedThisMonth} notice{work.assessedThisMonth === 1 ? "" : "s"} of assessment this month.</p>
        </div>
        <aside className="grid content-start gap-6">
          <MyTodos db={db} />
          <UnreadMessages db={db} />
          <MyNotes db={db} />
        </aside>
      </div>
    </>
  );
}

function HowItWorks({ onHide }: { onHide: () => void }) {
  const steps = [
    { title: "Check the return", body: "Open the case and work through the checking list. The platform ticks what it can verify; you confirm the rest and note any issue." },
    { title: "Ask if something is missing", body: "Send a written request for documents with a due date (s.64). Follow it up from Follow-ups; the case waits meanwhile." },
    { title: "Make the assessment", body: "Accept the return as filed, or adjust the chargeable income or TDS credit with a reason (s.72(2)). The tax is recalculated for you." },
    { title: "Issue the notice", body: "The Notice of Assessment goes to the taxpayer with the amount, the payment date (one month, s.85) and the objection period (s.76)." }
  ];
  return (
    <section aria-labelledby="how-title" className="grid gap-4 border border-line bg-surface p-5 sm:p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-1">
          <h2 id="how-title" className="font-serif text-xl">How assessing a return works</h2>
          <p className="text-sm text-muted">Checking a return and assessing it are separate steps. Sections refer to the GMC Income Tax Act 2025.</p>
        </div>
        <button type="button" onClick={onHide} aria-label="Hide this guide" className="grid size-8 place-items-center text-muted hover:bg-sunk hover:text-fg">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <ol className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {steps.map((s, i) => (
          <li key={s.title} className="grid content-start gap-1.5 border-t-2 border-primary pt-3">
            <span className="text-xs font-medium uppercase tracking-[0.14em] text-brand-ink">Step {i + 1}</span>
            <span className="font-medium">{s.title}</span>
            <span className="text-sm text-muted">{s.body}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function WorkList({ items }: { items: WorkItem[] }) {
  return (
    <ul className="grid border border-line bg-surface">
      {items.map((w) => (
        <li key={w.assessmentId} className="border-b border-line-soft last:border-0">
          <Link to={`/gmca/cases/${w.assessmentId}`} className="group grid gap-2 px-5 py-4 hover:bg-brand-50 sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:items-center sm:gap-5">
            <span className={cn("text-sm font-medium", w.overdue ? "text-rej-fg" : "text-brand-ink")}>{w.action}</span>
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate text-[15px] text-fg">{w.name}</span>
              <span className="text-xs text-muted">
                {w.kind === "INDIVIDUAL" ? "Individual" : "Corporate"} {w.year} · {w.reference} · {w.reason}
              </span>
            </span>
            <span className="flex items-center gap-3">
              {w.overdue ? <StatusBadge tone="rejected">Overdue</StatusBadge> : w.dueDate ? <span className="text-xs text-muted">Due {formatDate(w.dueDate, "short")}</span> : w.submittedAt ? <span className="text-xs text-muted">Filed {daysBetween(w.submittedAt, today())} days ago</span> : null}
              <ArrowRight className="size-4 text-muted transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** "About" picker for to-dos and notes: one of the officer's cases, or any taxpayer or company. */
function AboutField({ db, value, onChange }: { db: Db; value: string; onChange: (v: string) => void }) {
  const actor = useActor();
  const cases = db.assessments.filter((a) => a.assignedTo === actor.id && a.status !== "COMPLETED");
  const others = [...db.taxpayers.map((t) => ({ key: `INDIVIDUAL:${t.id}`, name: t.fullName })), ...db.companies.map((c) => ({ key: `COMPANY:${c.id}`, name: c.name }))].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <SelectField label="About (optional)" value={value} onChange={(e) => onChange(e.target.value)} hint="Linked items also show on the case and on the taxpayer's record.">
      <option value="">Nothing in particular</option>
      <optgroup label="My open cases">
        {cases.map((a) => <option key={a.id} value={`CASE:${a.id}`}>{caseLabel(db, a).name} · {caseLabel(db, a).reference}</option>)}
      </optgroup>
      <optgroup label="Taxpayers and companies">
        {others.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
      </optgroup>
    </SelectField>
  );
}

function parseAbout(v: string): { assessmentId?: string; about?: OwnerRef } {
  const [k, id] = v.split(":") as [string, string];
  if (!v) return {};
  if (k === "CASE") return { assessmentId: id };
  return { about: { kind: k as OwnerRef["kind"], id } };
}

/** Case or taxpayer a to-do or note is about, as a link. */
function AboutLink({ db, x }: { db: Db; x: { assessmentId?: string; about?: OwnerRef } }) {
  const c = x.assessmentId ? db.assessments.find((a) => a.id === x.assessmentId) : undefined;
  if (c) return <Link to={`/gmca/cases/${c.id}`} className="text-brand-ink underline-offset-4 hover:underline">{caseLabel(db, c).name}</Link>;
  if (x.about) return <Link to={`/gmca/taxpayers/${x.about.kind}/${x.about.id}`} className="text-brand-ink underline-offset-4 hover:underline">{ownerName(db, x.about)}</Link>;
  return null;
}

export function TodoDialog({ db, onClose, preset = "" }: { db: Db; onClose: () => void; preset?: string }) {
  const run = useRun();
  // Demo: a to-do is filled in, due in three days.
  const [form, setForm] = useState({ title: "Check the bank statements the taxpayer sent", due: addDays(today(), 3), about: preset });
  const save = () => {
    if (run((d, a) => addTask(d, a, { title: form.title, dueDate: form.due, ...parseAbout(form.about) }), "To-do added") !== undefined) onClose();
  };
  return (
    <Modal open onClose={onClose} title="New to-do" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Add to-do</Button></>}>
      <TextField label="What do you need to do?" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} autoFocus />
      <TextField label="By (optional)" type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />
      <AboutField db={db} value={form.about} onChange={(v) => setForm({ ...form, about: v })} />
    </Modal>
  );
}

export function NoteDialog({ db, onClose, preset = "" }: { db: Db; onClose: () => void; preset?: string }) {
  const run = useRun();
  // Demo: a note is filled in.
  const [form, setForm] = useState({ text: "Spoke to the taxpayer by phone. The missing statements will be uploaded this week.", about: preset });
  const save = () => {
    if (run((d, a) => addPersonalNote(d, a, form.text, parseAbout(form.about)), "Note saved") !== undefined) onClose();
  };
  return (
    <Modal open onClose={onClose} title="New note" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save note</Button></>}>
      <TextArea label="Note" rows={5} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} hint="Only you can see your notes." autoFocus />
      <AboutField db={db} value={form.about} onChange={(v) => setForm({ ...form, about: v })} />
    </Modal>
  );
}

export function TodoList({ db, tasks }: { db: Db; tasks: OfficerTask[] }) {
  const run = useRun();
  if (!tasks.length) return <p className="text-sm text-muted">No to-dos.</p>;
  return (
    <ul className="grid">
      {tasks.map((t) => {
        const late = !t.done && !!t.dueDate && t.dueDate < today();
        return (
          <li key={t.id} className="group flex items-start gap-3 border-b border-line-soft py-2.5 last:border-0">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={t.done} aria-label={`Done: ${t.title}`} onChange={(e) => run((d, a) => setTaskDone(d, a, t.id, e.target.checked))} />
            <span className="grid flex-1 gap-0.5 text-sm">
              <span className={cn(t.done && "text-muted line-through")}>{t.title}</span>
              {t.dueDate || t.assessmentId || t.about ? (
                <span className="flex flex-wrap gap-x-2 text-xs text-muted">
                  {t.dueDate ? <span className={cn(late && "font-medium text-rej-fg")}>{late ? "Overdue · " : ""}{formatDate(t.dueDate, "short")}</span> : null}
                  <AboutLink db={db} x={t} />
                </span>
              ) : null}
            </span>
            <button type="button" className="grid size-7 place-items-center text-muted opacity-60 hover:bg-sunk hover:text-fg group-hover:opacity-100" aria-label={`Delete ${t.title}`} onClick={() => run((d, a) => removeTask(d, a, t.id))}>
              <Trash2 className="size-3.5" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function NoteList({ db, notes }: { db: Db; notes: OfficerNote[] }) {
  const run = useRun();
  if (!notes.length) return <p className="text-sm text-muted">No notes.</p>;
  return (
    <ul className="grid gap-3">
      {notes.map((n) => (
        <li key={n.id} className="group flex items-start gap-2 border-l-2 border-line pl-3 text-sm">
          <span className="grid flex-1 gap-0.5">
            <span className="whitespace-pre-line">{n.text}</span>
            <span className="flex flex-wrap gap-x-2 text-xs text-muted">{formatDateTime(n.at)} <AboutLink db={db} x={n} /></span>
          </span>
          <button type="button" className="grid size-7 place-items-center text-muted opacity-60 hover:bg-sunk hover:text-fg group-hover:opacity-100" aria-label="Delete note" onClick={() => run((d, a) => removePersonalNote(d, a, n.id))}>
            <Trash2 className="size-3.5" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function MyTodos({ db }: { db: Db }) {
  const actor = useActor();
  const [adding, setAdding] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const tasks = tasksOf(db, actor.id);
  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);
  return (
    <section aria-labelledby="todo-title" className="grid gap-3 border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="todo-title" className="font-medium">My to-dos <span className="text-muted">{open.length}</span></h2>
        <Button size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus /> Add</Button>
      </div>
      <TodoList db={db} tasks={showDone ? [...open, ...done] : open} />
      {done.length ? <button type="button" className="w-fit text-xs text-brand-ink underline-offset-4 hover:underline" onClick={() => setShowDone(!showDone)}>{showDone ? "Hide" : "Show"} {done.length} done</button> : null}
      {adding ? <TodoDialog db={db} onClose={() => setAdding(false)} /> : null}
    </section>
  );
}

function MyNotes({ db }: { db: Db }) {
  const actor = useActor();
  const [adding, setAdding] = useState(false);
  const notes = db.officerNotes.filter((n) => n.ownerId === actor.id);
  return (
    <section aria-labelledby="notes-title" className="grid gap-3 border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="notes-title" className="flex items-center gap-2 font-medium"><StickyNote className="size-4 text-muted" aria-hidden="true" /> My notes <span className="text-muted">{notes.length}</span></h2>
        <Button size="sm" variant="secondary" onClick={() => setAdding(true)}><Plus /> Add</Button>
      </div>
      <NoteList db={db} notes={notes} />
      {adding ? <NoteDialog db={db} onClose={() => setAdding(false)} /> : null}
    </section>
  );
}

function UnreadMessages({ db }: { db: Db }) {
  const actor = useActor();
  const convs = conversationsFor(db, actor).filter((c) => unreadIn(c, actor.id) > 0);
  return (
    <section aria-labelledby="msg-title" className="grid gap-3 border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="msg-title" className="font-medium">Unread messages <span className="text-muted">{convs.length}</span></h2>
        <Link to="/gmca/messages" className="text-sm text-brand-ink underline-offset-4 hover:underline">Messages</Link>
      </div>
      {convs.length ? (
        <ul className="grid gap-2">
          {convs.slice(0, 4).map((c) => {
            const last = c.messages[c.messages.length - 1]!;
            return (
              <li key={c.id}>
                <Link to={`/gmca/messages?c=${c.id}`} className="grid gap-0.5 border-l-2 border-primary pl-3 text-sm hover:bg-brand-50">
                  <span className="font-medium">{userName(db, last.by)} · {c.kind === "STAFF" ? "colleague" : "taxpayer"}</span>
                  <span className="line-clamp-2 text-muted">{last.text}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted">Nothing unread.</p>
      )}
    </section>
  );
}

// ---------- Returns ----------

type View = "PENDING" | "COMPLETED";

/** Returns, one tab per return type. Pending shows the next step on each; Completed shows the outcome. */
export function OfficerReturnsPage({ query }: { query: URLSearchParams }) {
  useDocumentTitle("Returns");
  const db = useDb();
  const actor = useActor();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"INDIVIDUAL" | "CORPORATE">(query.get("tab") === "corporate" ? "CORPORATE" : "INDIVIDUAL");
  const [view, setView] = useState<View>(query.get("view") === "completed" ? "COMPLETED" : "PENDING");
  const [stage, setStage] = useState<Stage | "ALL">((query.get("stage") as Stage) ?? "ALL");
  const [who, setWho] = useState(query.get("assigned") ?? "me");
  const mineOrWho = (assignedTo?: string) => who === "ALL" || (who === "me" ? assignedTo === actor.id : who === "none" ? !assignedTo : assignedTo === who);
  const all = db.assessments.map((a) => ({ a, w: workItem(db, a) })).filter(({ a, w }) => mineOrWho(a.assignedTo) && (!q || `${w.name} ${w.reference}`.toLowerCase().includes(q.toLowerCase())));
  const count = (k: "INDIVIDUAL" | "CORPORATE", v: View) => all.filter(({ a }) => a.returnKind === k && (a.status === "COMPLETED") === (v === "COMPLETED")).length;
  const rows = all
    .filter(({ a, w }) => a.returnKind === kind && (view === "COMPLETED" ? a.status === "COMPLETED" : a.status !== "COMPLETED" && (stage === "ALL" || w.stage === stage)))
    .sort((x, y) => (view === "COMPLETED" ? (y.a.outcome?.at ?? "").localeCompare(x.a.outcome?.at ?? "") : x.w.rank - y.w.rank || (x.w.submittedAt ?? "").localeCompare(y.w.submittedAt ?? "")));
  const officers = db.users.filter((u) => u.role === "ASSESSOR");
  const unassigned = db.assessments.filter((a) => !a.assignedTo && a.status !== "COMPLETED").length;
  const label = (k: "INDIVIDUAL" | "CORPORATE") => (
    <>
      {k === "INDIVIDUAL" ? "Individual" : "Corporate"} <span className="text-muted">{count(k, "PENDING")} pending</span>
    </>
  );
  return (
    <>
      <PageHeader title="Returns" lead="Pending returns show the next step; completed ones show the assessment. Open one to work on it." />
      {unassigned && who === "me" ? (
        <p className="text-sm">
          {unassigned} return{unassigned === 1 ? " has" : "s have"} not been picked up.{" "}
          <button type="button" className="text-brand-ink underline underline-offset-4" onClick={() => setWho("none")}>Show {unassigned === 1 ? "it" : "them"}</button>
        </p>
      ) : null}
      <Tabs label="Return type" value={kind} onChange={setKind} tabs={[{ key: "INDIVIDUAL", label: label("INDIVIDUAL") }, { key: "CORPORATE", label: label("CORPORATE") }]}>
        <div className="grid gap-4">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div role="group" aria-label="Show" className="flex border border-line bg-surface text-sm">
              {(["PENDING", "COMPLETED"] as const).map((v) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={cn("px-5 py-2.5", view === v ? "bg-brand-50 font-medium text-brand-ink" : "text-fg-2 hover:bg-sunk")}>
                  {v === "PENDING" ? "Pending" : "Completed"} <span className="text-muted">{count(kind, v)}</span>
                </button>
              ))}
            </div>
            <div className="grid flex-1 gap-3 sm:grid-cols-3 lg:max-w-3xl">
              <div className="relative">
                <label htmlFor="rq" className="mb-1.5 block text-sm font-medium">Search</label>
                <Search aria-hidden="true" className="pointer-events-none absolute bottom-3 left-3 size-4 text-muted" />
                <input id="rq" className="control pl-9" placeholder="Name or reference" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <SelectField label="Officer" value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="me">Mine</option>
                <option value="none">Not picked up</option>
                <option value="ALL">Everyone</option>
                {officers.filter((u) => u.id !== actor.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </SelectField>
              {view === "PENDING" ? (
                <SelectField label="Stage" value={stage} onChange={(e) => setStage(e.target.value as Stage | "ALL")}>
                  <option value="ALL">All pending</option>
                  {(["NEW", "TO_CHECK", "WAITING", "RESPONSE", "READY"] as Stage[]).map((s2) => <option key={s2} value={s2}>{STAGE_LABEL[s2]}</option>)}
                </SelectField>
              ) : <span />}
            </div>
          </div>
          {view === "PENDING" ? (
            <DataTable
              caption={`Pending ${kind === "INDIVIDUAL" ? "individual" : "corporate"} returns`}
              rows={rows}
              rowKey={(r) => r.a.id}
              onRowClick={(r) => navigate(`/gmca/cases/${r.a.id}`)}
              minWidth="56rem"
              empty="Nothing pending with these filters."
              columns={[
                { key: "who", header: "Taxpayer", cell: (r) => <span className="grid"><Link className="font-medium text-brand-ink underline-offset-4 hover:underline" to={`/gmca/cases/${r.a.id}`}>{r.w.name}</Link><span className="text-xs text-muted">{r.a.year} · {r.w.reference}</span></span> },
                { key: "sub", header: "Filed", cell: (r) => formatDate(r.w.submittedAt, "short") },
                { key: "stage", header: "Stage", cell: (r) => <StageBadge stage={r.w.stage} /> },
                { key: "next", header: "Next step", cell: (r) => <span className="grid"><span className={cn(r.w.overdue && "font-medium text-rej-fg")}>{r.w.action}</span><span className="text-xs text-muted">{r.w.reason}</span></span> },
                { key: "off", header: "Officer", cell: (r) => userName(db, r.a.assignedTo) }
              ]}
            />
          ) : (
            <DataTable
              caption={`Completed ${kind === "INDIVIDUAL" ? "individual" : "corporate"} assessments`}
              rows={rows}
              rowKey={(r) => r.a.id}
              onRowClick={(r) => navigate(`/gmca/cases/${r.a.id}`)}
              minWidth="56rem"
              empty="No completed assessments with these filters."
              columns={[
                { key: "who", header: "Taxpayer", cell: (r) => <span className="grid"><Link className="font-medium text-brand-ink underline-offset-4 hover:underline" to={`/gmca/cases/${r.a.id}`}>{r.w.name}</Link><span className="text-xs text-muted">{r.a.year} · {r.w.reference}</span></span> },
                { key: "on", header: "Assessed", cell: (r) => formatDate(r.a.outcome?.at, "short") },
                { key: "basis", header: "Decision", cell: (r) => (r.a.outcome?.basis === "ADJUSTED" ? "With adjustments" : "As filed") },
                { key: "tax", header: "Assessed tax", align: "right", cell: (r) => formatMoney(r.a.outcome?.assessedTaxMinor ?? 0) },
                { key: "bal", header: "Balance", align: "right", cell: (r) => formatMoney(r.a.outcome?.balanceMinor ?? 0) },
                { key: "pay", header: "Payment", cell: (r) => { const l = db.liabilities.find((x) => x.id === r.a.liabilityId); return l ? <PaymentBadge status={liabilityStatus(db, l)} /> : <span className="text-muted">Nothing due</span>; } },
                { key: "off", header: "Officer", cell: (r) => userName(db, r.a.outcome?.by) }
              ]}
            />
          )}
        </div>
      </Tabs>
    </>
  );
}

// ---------- Follow-ups ----------

/** Information requests: what is waiting, what is late, what was answered. */
export function FollowUpsPage() {
  useDocumentTitle("Follow-ups");
  const db = useDb();
  const actor = useActor();
  const [tab, setTab] = useState<"OPEN" | "RESPONDED" | "CLOSED">("OPEN");
  const [mineOnly, setMineOnly] = useState(true);
  const [reminding, setReminding] = useState<InformationRequest | null>(null);
  const mine = (r: InformationRequest) => db.assessments.find((a) => a.id === r.assessmentId)?.assignedTo === actor.id;
  const list = db.infoRequests.filter((r) => (!mineOnly || mine(r)));
  const rows = list.filter((r) => r.status === tab).sort((a, b) => (tab === "OPEN" ? a.dueDate.localeCompare(b.dueDate) : b.requestedAt.localeCompare(a.requestedAt)));
  const late = list.filter((r) => r.status === "OPEN" && r.dueDate < today()).length;
  const count = (s: InformationRequest["status"]) => list.filter((r) => r.status === s).length;
  return (
    <>
      <PageHeader title="Follow-ups" lead="Requests for information you sent to taxpayers. Late ones come first; send a reminder or give more time." />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">{late ? <strong className="font-medium text-rej-fg">{late} late</strong> : "Nothing late"} · {count("OPEN")} waiting · {count("RESPONDED")} answered</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Only my cases
        </label>
      </div>
      <Tabs
        label="Requests"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "OPEN", label: <>Waiting <span className="text-muted">{count("OPEN")}</span></> },
          { key: "RESPONDED", label: <>Answered <span className="text-muted">{count("RESPONDED")}</span></> },
          { key: "CLOSED", label: <>Closed <span className="text-muted">{count("CLOSED")}</span></> }
        ]}
      >
        <DataTable
          caption="Information requests"
          rows={rows}
          rowKey={(r) => r.id}
          minWidth="60rem"
          empty={tab === "OPEN" ? "No requests waiting." : tab === "RESPONDED" ? "No answers to review." : "Nothing closed yet."}
          columns={[
            { key: "w", header: "Taxpayer", cell: (r) => <span className="grid"><Link to={`/gmca/cases/${r.assessmentId}`} className="font-medium text-brand-ink underline-offset-4 hover:underline">{ownerName(db, r.owner)}</Link><span className="text-xs text-muted">{r.reference}</span></span> },
            { key: "a", header: "Asked for", cell: (r) => <span className="line-clamp-2 max-w-[22rem] text-sm">{r.requiredDocuments.join(", ") || r.message}</span> },
            { key: "s", header: "Sent", cell: (r) => formatDate(r.requestedAt, "short") },
            {
              key: "d",
              header: tab === "OPEN" ? "Due" : tab === "RESPONDED" ? "Answered" : "Due",
              cell: (r) => {
                if (r.status === "RESPONDED") return formatDate(r.response?.at, "short");
                const days = daysBetween(today(), r.dueDate);
                return (
                  <span className="grid">
                    <span>{formatDate(r.dueDate, "short")}</span>
                    {r.status === "OPEN" ? <span className={cn("text-xs", days < 0 ? "font-medium text-rej-fg" : days <= 3 ? "text-act-fg" : "text-muted")}>{days < 0 ? `${-days} day${days === -1 ? "" : "s"} late` : days === 0 ? "Due today" : `${days} day${days === 1 ? "" : "s"} left`}</span> : null}
                  </span>
                );
              }
            },
            { key: "rm", header: "Reminders", cell: (r) => (r.reminders.length ? `${r.reminders.length}, last ${formatDate(r.reminders[r.reminders.length - 1]!.at, "short")}` : <span className="text-muted">None</span>) },
            {
              key: "x",
              header: <span className="sr-only">Action</span>,
              cell: (r) =>
                r.status === "OPEN" && mine(r) ? (
                  <Button size="sm" variant={r.dueDate < today() ? "primary" : "secondary"} onClick={() => setReminding(r)}><BellRing /> Remind</Button>
                ) : r.status === "RESPONDED" ? (
                  <Button size="sm" onClick={() => navigate(`/gmca/cases/${r.assessmentId}`)}>Review</Button>
                ) : null
            }
          ]}
        />
      </Tabs>
      {reminding ? <ReminderDialog key={reminding.id} req={reminding} open onClose={() => setReminding(null)} /> : null}
    </>
  );
}

// ---------- Messages ----------

export function OfficerMessagesPage({ query }: { query: URLSearchParams }) {
  useDocumentTitle("Messages");
  const db = useDb();
  const actor = useActor();
  const convs = conversationsFor(db, actor);
  const [filter, setFilter] = useState<"ALL" | Conversation["kind"]>("ALL");
  const [composing, setComposing] = useState(false);
  const selectedId = query.get("c") ?? convs[0]?.id;
  const selected = convs.find((c) => c.id === selectedId);
  const shown = convs.filter((c) => filter === "ALL" || c.kind === filter);
  return (
    <>
      <PageHeader title="Messages" lead="Talk to other tax officers, or to a taxpayer. Taxpayers never see conversations between officers." actions={<Button onClick={() => setComposing(true)}><MessageSquarePlus /> New message</Button>} />
      <div className="grid gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="grid content-start gap-3">
          <div role="group" aria-label="Show" className="flex border border-line bg-surface text-sm">
            {(["ALL", "STAFF", "TAXPAYER"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)} className={cn("flex-1 px-3 py-2", filter === k ? "bg-brand-50 font-medium text-brand-ink" : "text-fg-2 hover:bg-sunk")}>
                {k === "ALL" ? "All" : k === "STAFF" ? "Colleagues" : "Taxpayers"}
              </button>
            ))}
          </div>
          <ul className="grid border border-line bg-surface">
            {shown.map((c) => {
              const last = c.messages[c.messages.length - 1]!;
              const unread = unreadIn(c, actor.id);
              const other = c.kind === "STAFF" ? c.staffIds.filter((x) => x !== actor.id).map((x) => userName(db, x)).join(", ") : c.owner ? ownerName(db, c.owner) : "Taxpayer";
              return (
                <li key={c.id} className="border-b border-line-soft last:border-0">
                  <Link to={`/gmca/messages?c=${c.id}`} aria-current={c.id === selected?.id ? "true" : undefined} className={cn("grid gap-0.5 px-4 py-3 text-sm hover:bg-sunk", c.id === selected?.id && "bg-brand-50")}>
                    <span className="flex items-center justify-between gap-2">
                      <span className={cn("truncate", unread ? "font-medium text-fg" : "text-fg-2")}>{other}</span>
                      {unread ? <span className="grid min-w-5 place-items-center rounded-full bg-primary px-1.5 text-[11px] font-medium text-white">{unread}</span> : <span className="text-xs text-muted">{formatDate(last.at, "short")}</span>}
                    </span>
                    <span className="truncate text-xs text-muted">{c.kind === "STAFF" ? "Colleague" : "Taxpayer"} · {c.subject}</span>
                  </Link>
                </li>
              );
            })}
            {!shown.length ? <li className="px-4 py-3 text-sm text-muted">No conversations yet.</li> : null}
          </ul>
        </div>
        <div className="min-w-0 border border-line bg-surface p-5">
          {selected ? <ConversationThread key={selected.id} db={db} conv={selected} staffView /> : <EmptyState icon={MessageSquarePlus} title="No conversation open">Start one with New message, or from a case.</EmptyState>}
        </div>
      </div>
      {composing ? <ComposeDialog db={db} onClose={() => setComposing(false)} /> : null}
    </>
  );
}

function ComposeDialog({ db, onClose }: { db: Db; onClose: () => void }) {
  const actor = useActor();
  const run = useRun();
  const colleagues = db.users.filter((u) => u.role === "ASSESSOR" && u.status === "ACTIVE" && u.id !== actor.id);
  const myCases = db.assessments.filter((a) => a.assignedTo === actor.id);
  const [kind, setKind] = useState<Conversation["kind"]>("STAFF");
  const [to, setTo] = useState(colleagues[0]?.id ?? "");
  const [caseId, setCaseId] = useState("");
  const [taxpayer, setTaxpayer] = useState(myCases[0] ? `${myCases[0].owner.kind}:${myCases[0].owner.id}` : "");
  // Demo: a message is filled in.
  const [subject, setSubject] = useState("Relief evidence for 2026 returns");
  const [text, setText] = useState("Have you seen many expired disability certificates this year? I'd like us to treat them the same way.");
  const owners: { key: string; name: string }[] = [...db.taxpayers.map((t) => ({ key: `INDIVIDUAL:${t.id}`, name: t.fullName })), ...db.companies.map((c) => ({ key: `COMPANY:${c.id}`, name: c.name }))].sort((a, b) => a.name.localeCompare(b.name));
  const send = () => {
    const [k, id] = taxpayer.split(":") as [OwnerRef["kind"], string];
    const c = run((d, a) => startConversation(d, a, { kind, subject, text, staffIds: kind === "STAFF" ? [to] : undefined, owner: kind === "TAXPAYER" ? { kind: k, id } : undefined, assessmentId: caseId || undefined }), "Message sent");
    if (c) {
      onClose();
      navigate(`/gmca/messages?c=${c.id}`);
    }
  };
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title="New message"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={send}>Send</Button>
        </>
      }
    >
      <div role="group" aria-label="Write to" className="flex w-fit border border-line text-sm">
        {(["STAFF", "TAXPAYER"] as const).map((k) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cn("px-4 py-2", kind === k ? "bg-brand-50 font-medium text-brand-ink" : "text-fg-2 hover:bg-sunk")}>
            {k === "STAFF" ? "A colleague" : "A taxpayer"}
          </button>
        ))}
      </div>
      {kind === "STAFF" ? (
        <SelectField label="To" value={to} onChange={(e) => setTo(e.target.value)}>
          {colleagues.map((u) => <option key={u.id} value={u.id}>{u.name}{u.title ? `, ${u.title}` : ""}</option>)}
        </SelectField>
      ) : (
        <SelectField label="To" value={taxpayer} onChange={(e) => setTaxpayer(e.target.value)} hint="The taxpayer sees it under Messages and can reply.">
          {owners.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
        </SelectField>
      )}
      <SelectField label="About a case (optional)" value={caseId} onChange={(e) => setCaseId(e.target.value)}>
        <option value="">No case</option>
        {myCases.map((a) => <option key={a.id} value={a.id}>{caseLabel(db, a).name} · {caseLabel(db, a).reference} ({STAGE_LABEL[stageOf(a)].toLowerCase()})</option>)}
      </SelectField>
      <TextField label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <TextArea label="Message" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
    </Modal>
  );
}

// ---------- On a taxpayer's record ----------

/** What the officer is doing about this taxpayer: requests and reminders, notes, to-dos. */
export function TaxpayerWork({ owner }: { owner: OwnerRef }) {
  const db = useDb();
  const actor = useActor();
  const [adding, setAdding] = useState<"NOTE" | "TODO" | null>(null);
  const preset = `${owner.kind}:${owner.id}`;
  const caseIds = db.assessments.filter((a) => a.owner.kind === owner.kind && a.owner.id === owner.id).map((a) => a.id);
  const requests = db.infoRequests.filter((r) => caseIds.includes(r.assessmentId)).sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  const caseNotes = db.assessments.filter((a) => caseIds.includes(a.id)).flatMap((a) => a.notes.map((n) => ({ ...n, a })));
  const myNotes = db.officerNotes.filter((n) => n.ownerId === actor.id && concerns(db, n, owner));
  const todos = tasksOf(db, actor.id).filter((t) => concerns(db, t, owner));
  const t = today();
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <section className="grid content-start gap-3 border border-line bg-surface p-5">
        <h2 className="font-medium">Requests and reminders <span className="text-muted">{requests.length}</span></h2>
        {requests.length ? (
          <ul className="grid gap-3 text-sm">
            {requests.map((r) => (
              <li key={r.id} className="grid gap-0.5 border-l-2 border-line pl-3">
                <Link to={`/gmca/cases/${r.assessmentId}`} className="text-brand-ink underline-offset-4 hover:underline">{r.requiredDocuments.join(", ") || r.reference}</Link>
                <span className={cn("text-xs", r.status === "OPEN" && r.dueDate < t ? "font-medium text-rej-fg" : "text-muted")}>
                  {r.status === "OPEN" ? `Waiting, due ${formatDate(r.dueDate, "short")}${r.dueDate < t ? " (late)" : ""}` : r.status === "RESPONDED" ? "Answered, to review" : "Closed"}
                  {r.reminders.length ? ` · ${r.reminders.length} reminder${r.reminders.length === 1 ? "" : "s"}, last ${formatDate(r.reminders[r.reminders.length - 1]!.at, "short")}` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">No requests sent.</p>}
      </section>
      <section className="grid content-start gap-3 border border-line bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-medium">Notes <span className="text-muted">{caseNotes.length + myNotes.length}</span></h2>
          <Button size="sm" variant="secondary" onClick={() => setAdding("NOTE")}><Plus /> Add</Button>
        </div>
        <NoteList db={db} notes={myNotes} />
        {caseNotes.length ? (
          <ul className="grid gap-3 border-t border-line-soft pt-3 text-sm">
            {caseNotes.map((n) => (
              <li key={n.id} className="grid gap-0.5 border-l-2 border-line pl-3">
                <span className="whitespace-pre-line">{n.text}</span>
                <span className="text-xs text-muted">Case note · {formatDateTime(n.at)} · <Link to={`/gmca/cases/${n.a.id}`} className="text-brand-ink underline-offset-4 hover:underline">{caseLabel(db, n.a).reference}</Link></span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <section className="grid content-start gap-3 border border-line bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-medium">My to-dos <span className="text-muted">{todos.filter((x) => !x.done).length}</span></h2>
          <Button size="sm" variant="secondary" onClick={() => setAdding("TODO")}><Plus /> Add</Button>
        </div>
        <TodoList db={db} tasks={todos} />
      </section>
      {adding === "NOTE" ? <NoteDialog db={db} preset={preset} onClose={() => setAdding(null)} /> : null}
      {adding === "TODO" ? <TodoDialog db={db} preset={preset} onClose={() => setAdding(null)} /> : null}
    </div>
  );
}
