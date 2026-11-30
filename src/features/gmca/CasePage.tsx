import { AlertTriangle, BellRing, Check, CheckCircle2, ChevronDown, Circle, ListPlus, Plus, MessageSquarePlus, Undo2, UserCheck } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { Link, useActor, useDb, useDocumentTitle, useRun } from "../../app/core";
import { canActOnAssessment } from "../../domain/permissions";
import type { AdjustmentKind, Assessment, Db, DocumentReviewStatus, InformationRequest } from "../../domain/types";
import { formatDate, formatDateTime, maskId } from "../../lib/format";
import { formatMoney, parseAmountInput } from "../../lib/money";
import { cn } from "../../lib/utils";
import { addAdjustment, addNote, assessmentFigures, assignToMe, caseLabel, clearCheck, closeRequest, completeAssessment, finishChecking, noticeDates, recordCheck, removeAdjustment, reopenChecking, requestInformation, returnFor, sendReminder, startReview } from "../../services/assessment";
import { startConversation } from "../../services/chat";
import { checklistFor, type CheckItem } from "../../services/checklist";
import { addDays, today } from "../../services/clock";
import { CATEGORY_LABEL, setDocumentReview } from "../../services/documents";
import { answeredRequestsOf, daysBetween, openRequestsOf, stageOf, STAGE_LABEL } from "../../services/officerWork";
import { liabilityStatus } from "../../services/payments";
import { Button } from "../../shared/gmc/Button";
import { RadioGroup, SelectField, TextArea, TextField } from "../../shared/gmc/Form";
import { Alert, InfoTip, Modal, StatusBadge } from "../../shared/gmc/Layout";
import { CorporateReturnDetail } from "../employer/CorporatePages";
import { FiledDeclarations } from "../individual/IndividualPages";
import { ConversationThread } from "../shared/Conversation";
import { TodoDialog, TodoList } from "./OfficerPages";
import { Forbidden } from "../shared/TaxpayerShared";
import { CalcBreakdown, DocLink, DocReviewBadge, PageHeader, PaymentBadge, Tabs, userName } from "../shared/ui";

/**
 * One return, in the order a GMCA tax officer works it:
 * 1. Check the return (checking list; ask the taxpayer for anything missing, s.64).
 * 2. Make the assessment (s.72(2): accept as filed, or adjust).
 * 3. The Notice of Assessment is issued (s.76), with the payment date (s.85) and objection period.
 */
export function CasePage({ id }: { id: string }) {
  const db = useDb();
  const actor = useActor();
  const a = db.assessments.find((x) => x.id === id);
  const [asking, setAsking] = useState<CheckItem | null | undefined>(undefined);
  useDocumentTitle(a ? caseLabel(db, a).name : "Case");
  if (!a || !returnFor(db, a)) return <Forbidden />;
  const { name, reference } = caseLabel(db, a);
  const mine = canActOnAssessment(actor, a);
  const stage = stageOf(a);
  const ret = returnFor(db, a)!;
  const canRequest = mine && a.status !== "COMPLETED";
  const ask = (item: CheckItem | null) => setAsking(item);
  return (
    <>
      <PageHeader
        title={name}
        lead={`${a.returnKind === "INDIVIDUAL" ? "Individual" : "Corporate"} income tax return ${a.year} · ${reference} · submitted ${formatDate(ret.submittedAt, "short")}`}
        back={{ to: "/gmca/queue", label: "Returns" }}
        actions={
          <span className="flex flex-wrap items-center gap-2 text-sm text-muted">
            <StatusBadge tone={stage === "ASSESSED" ? "approved" : stage === "WAITING" || stage === "RESPONSE" ? "action" : stage === "NEW" ? "neutral" : "review"}>{STAGE_LABEL[stage]}</StatusBadge>
            Officer: {userName(db, a.assignedTo)}
            {canRequest ? <Button size="sm" onClick={() => ask(null)}><MessageSquarePlus /> Request documents</Button> : null}
          </span>
        }
      />
      <StageRail a={a} />
      <NextAction db={db} a={a} mine={mine} />
      <KeyFigures db={db} a={a} />
      <div className="grid gap-10 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="grid min-w-0 content-start gap-10">
          {a.status === "CHECKED" || a.status === "COMPLETED" ? <AssessStep db={db} a={a} mine={mine} /> : null}
          <CheckStep db={db} a={a} mine={mine} onAsk={canRequest ? ask : undefined} />
          <RequestsPanel db={db} a={a} mine={mine} onAsk={canRequest ? () => ask(null) : undefined} />
          <FullReturn db={db} a={a} />
        </div>
        <aside className="grid content-start gap-6">
          <TaxpayerCard db={db} a={a} />
          <SidePanels db={db} a={a} mine={mine} />
        </aside>
      </div>
      {asking !== undefined ? <RequestDialog db={db} a={a} item={asking} onClose={() => setAsking(undefined)} /> : null}
    </>
  );
}

// ---------- Where the case is ----------

function StageRail({ a }: { a: Assessment }) {
  const at = a.status === "COMPLETED" ? 2 : a.status === "CHECKED" ? 1 : 0;
  const steps = [
    { title: "Check the return", hint: "Confirm the checking list. Ask the taxpayer for anything missing." },
    { title: "Make the assessment", hint: "Accept the return as filed, or assess it with adjustments." },
    { title: "Notice issued", hint: "The taxpayer has the notice, the amount and the payment date." }
  ];
  return (
    <ol className="grid border border-line bg-surface sm:grid-cols-3" aria-label="Assessment steps">
      {steps.map((s, i) => {
        const done = i < at || a.status === "COMPLETED";
        const current = i === at && a.status !== "COMPLETED";
        return (
          <li key={s.title} aria-current={current ? "step" : undefined} className={cn("flex gap-3 px-5 py-4", i > 0 && "border-t border-line-soft sm:border-l sm:border-t-0", current && "bg-brand-50")}>
            <span aria-hidden="true" className={cn("grid size-7 shrink-0 place-items-center rounded-full border text-xs font-medium", done ? "border-ok-line bg-ok-bg text-ok-fg" : current ? "border-primary bg-primary text-white" : "border-line text-muted")}>
              {done ? <Check className="size-4" /> : i + 1}
            </span>
            <span className="grid gap-0.5">
              <span className={cn("text-sm font-medium", current ? "text-brand-ink" : "text-fg")}>{s.title}</span>
              <span className="text-xs text-muted">{s.hint}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** The one thing to do next on this case, with its button. */
function NextAction({ db, a, mine }: { db: Db; a: Assessment; mine: boolean }) {
  const run = useRun();
  const [reminding, setReminding] = useState(false);
  const open = openRequestsOf(db, a.id);
  const req = open[0];
  const answered = answeredRequestsOf(db, a.id);
  const items = checklistFor(db, a);
  const done = items.filter((x) => x.done).length;
  if (a.status === "COMPLETED") return null;
  if (!a.assignedTo)
    return (
      <Alert tone="review" title="Nobody has picked this up" action={<Button size="sm" onClick={() => run((d, ac) => assignToMe(d, ac, a.id), "The case is yours")}><UserCheck /> Pick up</Button>}>
        Pick it up to check and assess it. It then appears on your Home page.
      </Alert>
    );
  if (!mine) return <Alert tone="review">{userName(db, a.assignedTo)} is working on this case. You can read it and leave a case note.</Alert>;
  if (a.status === "ASSIGNED")
    return (
      <Alert tone="action" title="Start checking" action={<Button size="sm" onClick={() => run((d, ac) => startReview(d, ac, a.id), "Checking started")}>Start checking</Button>}>
        The taxpayer will see that GMCA is reviewing the return.
      </Alert>
    );
  if (a.status === "RESPONSE_RECEIVED" && answered.length) return <>{answered.map((r) => <ResponseReview key={r.id} db={db} req={r} />)}</>;
  if (a.status === "INFO_REQUIRED" && req) {
    const late = req.dueDate < today();
    return (
      <>
        <Alert
          tone={late ? "rejected" : "action"}
          title={`${late ? `The answer is ${daysBetween(req.dueDate, today())} day${daysBetween(req.dueDate, today()) === 1 ? "" : "s"} late` : "Waiting for the taxpayer"}${open.length > 1 ? ` · ${open.length} requests open` : ""}`}
          action={
            <span className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setReminding(true)}><BellRing /> Send a reminder</Button>
              <Button size="sm" variant="secondary" onClick={() => run((d, ac) => closeRequest(d, ac, req.id), "Request withdrawn")}>Withdraw request</Button>
            </span>
          }
        >
          {open.length > 1 ? "Earliest: " : ""}{req.reference} asked for: {req.requiredDocuments.join(", ") || "information"}. Due {formatDate(req.dueDate, "short")}.
          {req.reminders.length ? ` ${req.reminders.length} reminder${req.reminders.length === 1 ? "" : "s"} sent, last on ${formatDate(req.reminders[req.reminders.length - 1]!.at, "short")}.` : ""} You can go on checking the other items meanwhile.
        </Alert>
        <ReminderDialog req={req} open={reminding} onClose={() => setReminding(false)} />
      </>
    );
  }
  if (a.status === "UNDER_REVIEW")
    return (
      <Alert
        tone={done === items.length ? "approved" : "review"}
        title={done === items.length ? "Every item is checked" : `${done} of ${items.length} items checked`}
        action={<Button size="sm" disabled={done < items.length} onClick={() => run((d, ac) => finishChecking(d, ac, a.id), "Checking finished. Make the assessment.")}>Finish checking</Button>}
      >
        {done === items.length ? "Finish checking to make the assessment." : "Work through the checking list below. Items the platform could check are already ticked."}
      </Alert>
    );
  if (a.status === "CHECKED")
    return (
      <Alert tone="approved" title="Checking finished" action={<Button size="sm" variant="secondary" onClick={() => run((d, ac) => reopenChecking(d, ac, a.id), "Checking reopened")}>Reopen checking</Button>}>
        Make the assessment below. Reopen checking if you need to ask the taxpayer something first.
      </Alert>
    );
  return null;
}

export function ReminderDialog({ req, open, onClose }: { req: InformationRequest; open: boolean; onClose: () => void }) {
  const run = useRun();
  const [due, setDue] = useState(req.dueDate < today() ? addDays(today(), 7) : req.dueDate);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Send a reminder"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { if (run((d, ac) => sendReminder(d, ac, req.id, due), "Reminder sent") !== undefined) onClose(); }}><BellRing /> Send reminder</Button>
        </>
      }
    >
      <p className="text-sm text-muted">The taxpayer gets a notification asking them to answer {req.reference}. The reminder is recorded with the request.</p>
      <TextField label="Answer by" type="date" min={today()} value={due} onChange={(e) => setDue(e.target.value)} hint={req.dueDate < today() ? "The original date has passed, so give a new one." : "Keep the date, or give more time."} />
    </Modal>
  );
}

function ResponseReview({ db, req }: { db: Db; req: InformationRequest }) {
  const run = useRun();
  const r = req.response!;
  return (
    <section className="grid gap-3 border border-act-line bg-act-bg p-5 text-act-fg">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">The taxpayer answered {req.reference}</h2>
        <span className="text-xs">{formatDateTime(r.at)}</span>
      </div>
      <p className="text-sm">You asked: {req.message}</p>
      <div className="grid gap-2 border border-line bg-surface p-4 text-sm text-fg">
        <p className="whitespace-pre-line">{r.message || "No message, documents only."}</p>
        {r.docIds.length ? (
          <ul className="grid gap-1">
            {r.docIds.map((x) => {
              const doc = db.documents.find((dd) => dd.id === x);
              return doc ? <li key={x}><DocLink doc={doc}>{doc.fileName}</DocLink></li> : null;
            })}
          </ul>
        ) : null}
      </div>
      <p className="text-sm">Open the documents, mark them under the checking list, then continue. If it isn't enough, continue and send a new request.</p>
      <div>
        <Button size="sm" onClick={() => run((d, ac) => closeRequest(d, ac, req.id), "Response reviewed. Continue checking.")}>Response reviewed, continue checking</Button>
      </div>
    </section>
  );
}

function KeyFigures({ db, a }: { db: Db; a: Assessment }) {
  const f = assessmentFigures(db, a);
  const assessed = a.outcome;
  const declaredBalance = f.declared.taxMinor - f.declared.creditsMinor - f.prepaidMinor;
  const cells = [
    { label: "Chargeable income", value: formatMoney(assessed?.chargeableMinor ?? f.declared.chargeableMinor) },
    { label: assessed ? "Assessed tax" : "Tax on the return", value: formatMoney(assessed?.assessedTaxMinor ?? f.declared.taxMinor) },
    { label: "TDS and payments", value: formatMoney((assessed?.creditsMinor ?? f.declared.creditsMinor) + f.prepaidMinor) },
    { label: assessed ? (assessed.balanceMinor < 0 ? "Credit assessed" : "Balance assessed") : declaredBalance < 0 ? "Credit on the return" : "Left to pay on the return", value: formatMoney(Math.abs(assessed?.balanceMinor ?? declaredBalance)) }
  ];
  return (
    <dl className="grid grid-cols-2 border border-line bg-surface lg:grid-cols-4">
      {cells.map((c, i) => (
        <div key={c.label} className={cn("grid gap-1 px-5 py-4", i % 2 === 1 && "border-l border-line-soft", i >= 2 && "border-t border-line-soft lg:border-t-0", i === 2 && "lg:border-l")}>
          <dt className="text-[13px] text-muted">{c.label}</dt>
          <dd className="num font-serif text-[1.5rem] leading-tight">{c.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------- Step 1: checking the return ----------

function CheckStep({ db, a, mine, onAsk }: { db: Db; a: Assessment; mine: boolean; onAsk?: (item: CheckItem | null) => void }) {
  const items = checklistFor(db, a);
  const editable = mine && (a.status === "UNDER_REVIEW" || a.status === "INFO_REQUIRED" || a.status === "RESPONSE_RECEIVED");
  const [open, setOpen] = useState(a.status !== "COMPLETED" && a.status !== "CHECKED");
  const done = items.filter((x) => x.done).length;
  const canAsk = editable && !!onAsk;
  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <div className="flex items-center gap-1.5">
            <InfoTip label="checking the return">
              Checking confirms the return is complete and its figures are supported, before any decision on the tax. The platform ticks what it can verify from records GMCA already holds (identity, employer declarations, relief limits, the calculation). You confirm the rest. When something is missing, ask the taxpayer in writing (Income Tax Act 2025, s.64) and give a reasonable time to answer.
            </InfoTip>
            <h2 className="font-serif text-xl sm:text-[1.375rem]">1 · Check the return</h2>
          </div>
          <p className="text-sm text-muted">{done} of {items.length} done{items.some((x) => x.issue) ? ` · ${items.filter((x) => x.issue).length} issue${items.filter((x) => x.issue).length === 1 ? "" : "s"} noted` : ""}</p>
        </div>
        <span className="flex gap-2">
          {a.status === "CHECKED" || a.status === "COMPLETED" ? <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} checking list <ChevronDown className={cn("transition-transform", open && "rotate-180")} /></Button> : null}
        </span>
      </div>
      <div className="h-1.5 w-full bg-sunk" role="progressbar" aria-label="Checking progress" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}>
        <div className="h-full bg-primary transition-[width]" style={{ width: `${(done / Math.max(1, items.length)) * 100}%` }} />
      </div>
      {open ? (
        <ol className="grid border border-line bg-surface">
          {items.map((item) => (
            <CheckRow key={item.key} db={db} a={a} item={item} editable={editable} canAsk={canAsk} onAsk={() => onAsk?.(item)} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function CheckRow({ db, a, item, editable, canAsk, onAsk }: { db: Db; a: Assessment; item: CheckItem; editable: boolean; canAsk: boolean; onAsk: () => void }) {
  const run = useRun();
  const [expanded, setExpanded] = useState(!item.done && editable);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const linked = db.infoRequests.filter((r) => r.assessmentId === a.id && r.checkKey === item.key);
  // A document nobody has looked at yet can't be waved through: mark each one first.
  const unreviewed = item.docIds.some((x) => (db.documents.find((d) => d.id === x)?.reviewStatus ?? "UPLOADED") === "UPLOADED");
  const icon = item.issue ? (
    <AlertTriangle className="size-5 text-act-fg" aria-hidden="true" />
  ) : item.done ? (
    <CheckCircle2 className="size-5 text-ok-fg" aria-hidden="true" />
  ) : item.system && !item.system.ok ? (
    <AlertTriangle className="size-5 text-rej-fg" aria-hidden="true" />
  ) : (
    <Circle className="size-5 text-muted" aria-hidden="true" />
  );
  const state = item.issue ? "Issue noted" : item.record ? `Confirmed by ${userName(db, item.record.by)}` : item.done ? "Checked by the platform" : item.system && !item.system.ok ? "The platform found a problem" : "To check";
  return (
    <li className="border-b border-line-soft last:border-0">
      <button type="button" className="flex w-full items-start gap-3 px-5 py-4 text-left hover:bg-sunk" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {icon}
        <span className="grid flex-1 gap-0.5">
          <span className="text-[15px] font-medium text-fg">{item.title}</span>
          <span className={cn("text-xs", item.issue ? "text-act-fg" : item.done ? "text-ok-fg" : item.system && !item.system.ok ? "text-rej-fg" : "text-muted")}>{state}</span>
        </span>
        <ChevronDown className={cn("mt-1 size-4 shrink-0 text-muted transition-transform", expanded && "rotate-180")} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="grid gap-3 px-5 pb-5 pl-[3.25rem] text-sm">
          <p className="text-muted">{item.how}</p>
          {item.system ? (
            <ul className="grid gap-1 border-l-2 border-line pl-3">
              {item.system.evidence.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          ) : null}
          {item.key === "documents" ? <DocumentReview db={db} a={a} editable={editable} /> : item.docIds.length ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1">
              {item.docIds.map((x) => {
                const doc = db.documents.find((dd) => dd.id === x);
                return doc ? <li key={x}><DocLink doc={doc}>{doc.fileName}</DocLink></li> : null;
              })}
            </ul>
          ) : null}
          {item.record ? (
            <p className={cn("border px-3 py-2", item.issue ? "border-act-line bg-act-bg text-act-fg" : "border-ok-line bg-ok-bg text-ok-fg")}>
              {item.issue ? `Issue: ${item.record.note}` : "Confirmed"}{item.record.note && !item.issue ? `: ${item.record.note}` : ""} · {userName(db, item.record.by)}, {formatDateTime(item.record.at)}
            </p>
          ) : null}
          {linked.map((r) => (
            <p key={r.id} className="text-xs text-muted">
              Asked the taxpayer in {r.reference} on {formatDate(r.requestedAt, "short")} · {r.status === "OPEN" ? `waiting, due ${formatDate(r.dueDate, "short")}` : r.status === "RESPONDED" ? "answered" : "closed"}
            </p>
          ))}
          {editable ? (
            noting ? (
              <form
                className="grid gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (run((d, ac) => recordCheck(d, ac, a.id, item.key, "ISSUE", note), "Issue noted") !== undefined) {
                    setNoting(false);
                    setNote("");
                  }
                }}
              >
                <TextArea label="What is wrong?" rows={2} value={note} onChange={(e) => setNote(e.target.value)} hint="Internal. You decide what to do about it when you make the assessment, or ask the taxpayer." />
                <span className="flex gap-2">
                  <Button size="sm" type="submit">Save issue</Button>
                  <Button size="sm" variant="secondary" onClick={() => setNoting(false)}>Cancel</Button>
                </span>
              </form>
            ) : (
              <span className="flex flex-wrap gap-2">
                {!item.record && !(item.key === "documents" && unreviewed) ? <Button size="sm" onClick={() => run((d, ac) => recordCheck(d, ac, a.id, item.key, "OK", ""), "Confirmed")}><Check /> Looks right</Button> : null}
                {!item.issue ? <Button size="sm" variant="secondary" onClick={() => setNoting(true)}><AlertTriangle /> Note an issue</Button> : null}
                {canAsk ? <Button size="sm" variant="secondary" onClick={onAsk}><MessageSquarePlus /> Request documents</Button> : null}
                {item.record ? <Button size="sm" variant="ghost" onClick={() => run((d, ac) => clearCheck(d, ac, a.id, item.key))}><Undo2 /> Undo</Button> : null}
              </span>
            )
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function DocumentReview({ db, a, editable }: { db: Db; a: Assessment; editable: boolean }) {
  const run = useRun();
  const docs = checklistFor(db, a).find((x) => x.key === "documents")?.docIds.map((x) => db.documents.find((d) => d.id === x)!).filter(Boolean) ?? [];
  if (!docs.length) return null;
  return (
    <ul className="grid border border-line-soft">
      {docs.map((doc) => (
        <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-3 py-2 last:border-0">
          <span className="grid">
            <DocLink doc={doc}>{doc.fileName}</DocLink>
            <span className="text-xs text-muted">{CATEGORY_LABEL[doc.category]}</span>
          </span>
          {editable ? (
            <select aria-label={`Review of ${doc.fileName}`} className="control h-8 w-48 text-sm" value={doc.reviewStatus ?? "UPLOADED"} onChange={(e) => run((d, ac) => setDocumentReview(d, ac, doc.id, e.target.value as DocumentReviewStatus))}>
              <option value="UPLOADED">Not reviewed</option>
              <option value="ACCEPTED">Accepted</option>
              <option value="EVIDENCE_REQUIRED">Need a better one</option>
              <option value="REJECTED">Rejected</option>
            </select>
          ) : (
            <DocReviewBadge status={doc.reviewStatus} />
          )}
        </li>
      ))}
    </ul>
  );
}

/** Every request on the case: what was asked, when it is due, reminders, and what came back. */
function RequestsPanel({ db, a, mine, onAsk }: { db: Db; a: Assessment; mine: boolean; onAsk?: () => void }) {
  const run = useRun();
  const [reminding, setReminding] = useState<InformationRequest | null>(null);
  const requests = db.infoRequests.filter((r) => r.assessmentId === a.id).sort((x, y) => y.requestedAt.localeCompare(x.requestedAt));
  const t = today();
  return (
    <section className="grid gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <h2 className="font-serif text-xl sm:text-[1.375rem]">Documents requested</h2>
          <p className="text-sm text-muted">{requests.length ? `${requests.filter((r) => r.status === "OPEN").length} waiting · ${requests.filter((r) => r.status === "RESPONDED").length} answered · ${requests.filter((r) => r.status === "CLOSED").length} closed` : "Nothing requested from the taxpayer yet."}</p>
        </div>
        {onAsk ? <Button size="sm" variant="secondary" onClick={onAsk}><MessageSquarePlus /> Request documents</Button> : null}
      </div>
      {requests.length ? (
        <ul className="grid border border-line bg-surface">
          {requests.map((r) => {
            const late = r.status === "OPEN" && r.dueDate < t;
            return (
              <li key={r.id} className="grid gap-2 border-b border-line-soft px-5 py-4 text-sm last:border-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{r.requiredDocuments.join(", ") || "Information"}</span>
                  <StatusBadge tone={r.status === "OPEN" ? (late ? "rejected" : "action") : r.status === "RESPONDED" ? "review" : "neutral"}>
                    {r.status === "OPEN" ? (late ? `${daysBetween(r.dueDate, t)} days late` : `Due ${formatDate(r.dueDate, "short")}`) : r.status === "RESPONDED" ? "Answered, to review" : r.response ? "Answered, reviewed" : "Withdrawn"}
                  </StatusBadge>
                </div>
                <p className="text-muted">{r.message}</p>
                <p className="text-xs text-muted">
                  {r.reference} · sent {formatDate(r.requestedAt, "short")} by {userName(db, r.requestedBy)}
                  {r.reminders.length ? ` · ${r.reminders.length} reminder${r.reminders.length === 1 ? "" : "s"}, last ${formatDate(r.reminders[r.reminders.length - 1]!.at, "short")}` : ""}
                  {r.letterDocId ? <> · <Link to={`/documents/${r.letterDocId}`} className="text-brand-ink underline-offset-4 hover:underline">Letter</Link></> : null}
                </p>
                {r.response ? (
                  <div className="grid gap-1 border-l-2 border-line pl-3">
                    <span className="text-xs text-muted">Answer, {formatDateTime(r.response.at)}</span>
                    {r.response.message ? <span>{r.response.message}</span> : null}
                    <span className="flex flex-wrap gap-x-4">{r.response.docIds.map((x) => { const doc = db.documents.find((dd) => dd.id === x); return doc ? <DocLink key={x} doc={doc}>{doc.fileName}</DocLink> : null; })}</span>
                  </div>
                ) : null}
                {mine && a.status !== "COMPLETED" ? (
                  <span className="flex flex-wrap gap-2">
                    {r.status === "OPEN" ? <Button size="sm" variant={late ? "primary" : "secondary"} onClick={() => setReminding(r)}><BellRing /> Remind</Button> : null}
                    {r.status === "OPEN" ? <Button size="sm" variant="ghost" onClick={() => run((d, ac) => closeRequest(d, ac, r.id), "Request withdrawn")}>Withdraw</Button> : null}
                    {r.status === "RESPONDED" ? <Button size="sm" onClick={() => run((d, ac) => closeRequest(d, ac, r.id), "Answer reviewed")}>Mark answer reviewed</Button> : null}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {reminding ? <ReminderDialog key={reminding.id} req={reminding} open onClose={() => setReminding(null)} /> : null}
    </section>
  );
}

/** Written request for information (s.64), optionally about one checking-list item. */
function RequestDialog({ db, a, item, onClose }: { db: Db; a: Assessment; item: CheckItem | null; onClose: () => void }) {
  const run = useRun();
  const [message, setMessage] = useState(item?.record?.note ? `${item.record.note} Please send the documents below.` : "");
  const [docs, setDocs] = useState("");
  const [due, setDue] = useState(addDays(today(), db.config.informationRequestDays));
  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title="Request documents"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { if (run((d, ac) => requestInformation(d, ac, a.id, message, docs.split("\n"), due, item?.key), "Request sent. It is in your follow-ups.") !== undefined) onClose(); }}><MessageSquarePlus /> Send request</Button>
        </>
      }
    >
      <p className="text-sm text-muted">
        {item ? <>About: <strong className="font-medium text-fg">{item.title}</strong>. </> : null}
        The taxpayer gets an official letter and a notification. You follow it up under <em>Follow-ups</em>.
      </p>
      <TextArea label="What you need and why" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
      <TextArea label="Documents to send (one per line)" rows={3} value={docs} onChange={(e) => setDocs(e.target.value)} />
      <TextField label="Answer by" type="date" min={today()} value={due} onChange={(e) => setDue(e.target.value)} hint={`Default ${db.config.informationRequestDays} days. The Act asks for a reasonable time (s.64).`} />
    </Modal>
  );
}

// ---------- Step 2: making the assessment ----------

const ADJ_TYPES: { key: string; label: string; kind: AdjustmentKind; sign: 1 | -1 }[] = [
  { key: "ADD_INCOME", label: "Add to chargeable income", kind: "INCOME", sign: 1 },
  { key: "LESS_INCOME", label: "Reduce chargeable income", kind: "INCOME", sign: -1 },
  { key: "LESS_CREDIT", label: "Reduce the TDS credit", kind: "CREDIT", sign: -1 },
  { key: "ADD_CREDIT", label: "Increase the TDS credit", kind: "CREDIT", sign: 1 }
];

function AssessStep({ db, a, mine }: { db: Db; a: Assessment; mine: boolean }) {
  const run = useRun();
  const f = assessmentFigures(db, a);
  const issues = checklistFor(db, a).filter((x) => x.issue);
  const [basis, setBasis] = useState<"AS_FILED" | "ADJUSTED">(a.adjustments.length || issues.length ? "ADJUSTED" : "AS_FILED");
  const [adj, setAdj] = useState({ type: "ADD_INCOME", label: "", amount: "", reason: "" });
  const [summary, setSummary] = useState("");
  const [confirming, setConfirming] = useState(false);
  const editable = mine && a.status === "CHECKED";
  const dates = a.outcome ?? noticeDates(a, today());
  const defaultSummary = basis === "AS_FILED" ? "The return was checked and is accepted as filed." : `The return was checked and assessed with ${a.adjustments.length === 1 ? "the adjustment" : "the adjustments"} shown.`;

  if (a.status === "COMPLETED" && a.outcome) return <Outcome db={db} a={a} />;
  const type = ADJ_TYPES.find((t) => t.key === adj.type)!;
  const amount = parseAmountInput(adj.amount);
  return (
    <section className="grid gap-5 border-2 border-primary bg-surface p-5 sm:p-6">
      <div className="flex items-center gap-1.5">
        <InfoTip label="making the assessment">
          The assessment is the decision on the tax, separate from checking. Under the Income Tax Act 2025, s.72(2), the officer either accepts the return and assesses it as filed, or does not accept it and determines the chargeable income to the best of their judgement. Adjust the chargeable income or the TDS credit: the platform recalculates the tax with the rules the return was filed under. The taxpayer's declaration is never changed.
        </InfoTip>
        <h2 className="font-serif text-xl sm:text-[1.375rem]">2 · Make the assessment</h2>
      </div>
      {issues.length ? (
        <div className="grid gap-1 border border-act-line bg-act-bg px-4 py-3 text-sm text-act-fg">
          <p className="font-medium">Issues noted while checking</p>
          <ul className="list-disc pl-5">{issues.map((x) => <li key={x.key}>{x.title}: {x.record?.note}</li>)}</ul>
        </div>
      ) : null}
      {editable ? (
        <RadioGroup
          legend="Decision"
          name="basis"
          value={basis}
          onChange={(v) => setBasis(v)}
          layout="cards"
          options={[
            { value: "AS_FILED", label: "Accept the return as filed", description: "The tax is what the return shows." },
            { value: "ADJUSTED", label: "Assess with adjustments", description: "Change the chargeable income or the TDS credit, with a reason for each." }
          ]}
        />
      ) : null}

      {basis === "ADJUSTED" || a.adjustments.length ? (
        <div className="grid gap-3">
          <h3 className="font-medium">Adjustments</h3>
          {a.adjustments.length ? (
            <ul className="grid border border-line-soft">
              {a.adjustments.map((x) => (
                <li key={x.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-line-soft px-4 py-3 text-sm last:border-0">
                  <span className="grid gap-0.5">
                    <span className="font-medium">{x.label}</span>
                    <span className="text-muted">{x.kind === "INCOME" ? "Chargeable income" : "TDS credit"} {x.amountMinor > 0 ? "+" : "−"}{formatMoney(Math.abs(x.amountMinor))} · {x.reason}</span>
                  </span>
                  {editable ? <Button size="sm" variant="ghost" onClick={() => run((d, ac) => removeAdjustment(d, ac, a.id, x.id), "Adjustment removed")}>Remove</Button> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">No adjustments yet.</p>
          )}
          {editable ? (
            <form
              className="grid gap-3 border border-line-soft bg-sunk p-4 sm:grid-cols-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (amount === null) return;
                if (run((d, ac) => addAdjustment(d, ac, a.id, type.kind, adj.label, type.sign * amount, adj.reason), "Adjustment added") !== undefined) setAdj({ ...adj, label: "", amount: "", reason: "" });
              }}
            >
              <SelectField label="Type" className="sm:col-span-2" value={adj.type} hint={type.kind === "INCOME" ? "For example unreported income, or a relief or expense that is not allowed." : "For example TDS the employer's declarations don't show."} onChange={(e) => setAdj({ ...adj, type: e.target.value })}>
                {ADJ_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </SelectField>
              <TextField label="What it is" value={adj.label} onChange={(e) => setAdj({ ...adj, label: e.target.value })} hint="Shown on the notice, e.g. Disability relief not allowed" />
              <TextField label="Amount" prefix="$" inputMode="decimal" value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} hint="The income or credit amount, not the tax" />
              <TextArea label="Reason" className="sm:col-span-2" rows={2} value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
              <div className="sm:col-span-2"><Button size="sm" type="submit" variant="secondary" disabled={amount === null || amount === 0}><ListPlus /> Add adjustment</Button></div>
            </form>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-2">
        <h3 className="font-medium">The notice will show</h3>
        <table className="w-full border border-line text-sm">
          <caption className="sr-only">Return compared with the assessment</caption>
          <thead className="bg-table-head text-table-head-fg">
            <tr>
              <th scope="col" className="px-4 py-2 text-left font-medium"> </th>
              <th scope="col" className="px-4 py-2 text-right font-medium">On the return</th>
              <th scope="col" className="px-4 py-2 text-right font-medium">Assessed</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["Chargeable income", f.declared.chargeableMinor, f.chargeableMinor],
              ["Tax", f.declared.taxMinor, f.taxMinor],
              ["Less TDS credit", -f.declared.creditsMinor, -f.creditsMinor],
              ...(f.prepaidMinor ? [["Less paid with the return", -f.prepaidMinor, -f.prepaidMinor] as const] : []),
              ["Balance payable", f.declared.taxMinor - f.declared.creditsMinor - f.prepaidMinor, f.balanceMinor]
            ].map(([label, x, y], i, all) => (
              <tr key={label as string} className={cn("border-t border-line-soft", i === all.length - 1 && "bg-sunk font-medium")}>
                <th scope="row" className="px-4 py-2 text-left font-normal">{label}</th>
                <td className="num px-4 py-2 text-right">{formatMoney(x as number)}</td>
                <td className={cn("num px-4 py-2 text-right", x !== y && "font-medium text-brand-ink")}>{formatMoney(y as number)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-xs text-muted">
          {f.balanceMinor > 0 ? `Payable by ${formatDate(dates.paymentDueDate)} (one month, s.85). ` : f.balanceMinor < 0 ? "The taxpayer has a credit. No refund rule is configured yet. " : "Nothing more to pay. "}
          Objection within {a.returnKind === "CORPORATE" ? "2 months" : "30 days"} of the notice, by {formatDate(dates.objectionDueDate)} (s.76(3)).
        </p>
      </div>

      {editable ? (
        <>
          <TextArea label="Reason on the notice" rows={2} value={summary} placeholder={defaultSummary} onChange={(e) => setSummary(e.target.value)} hint="Leave it empty to use the text shown." />
          <div>
            <Button onClick={() => setConfirming(true)} disabled={basis === "ADJUSTED" && !a.adjustments.length}>Issue the Notice of Assessment</Button>
            {basis === "ADJUSTED" && !a.adjustments.length ? <p className="mt-2 text-xs text-muted">Add an adjustment, or choose to accept the return as filed.</p> : null}
            {basis === "AS_FILED" && a.adjustments.length ? <p className="mt-2 text-xs text-act-fg">Remove the adjustments to accept the return as filed.</p> : null}
          </div>
          <Modal
            open={confirming}
            onClose={() => setConfirming(false)}
            title="Issue the notice?"
            footer={
              <>
                <Button variant="secondary" onClick={() => setConfirming(false)}>Cancel</Button>
                <Button onClick={() => { if (run((d, ac) => completeAssessment(d, ac, a.id, basis, summary || defaultSummary), "Notice of Assessment issued") !== undefined) setConfirming(false); }}>Yes, issue it</Button>
              </>
            }
          >
            <p className="text-sm">
              {basis === "AS_FILED" ? "Accepted as filed" : `Assessed with ${a.adjustments.length} adjustment${a.adjustments.length === 1 ? "" : "s"}`}: tax {formatMoney(f.taxMinor)}, balance {formatMoney(f.balanceMinor)}. The case is then locked, and the taxpayer is notified.
            </p>
          </Modal>
        </>
      ) : !mine ? (
        <p className="text-sm text-muted">Only the officer working the case issues the notice.</p>
      ) : null}
    </section>
  );
}

function Outcome({ db, a }: { db: Db; a: Assessment }) {
  const o = a.outcome!;
  const l = a.liabilityId ? db.liabilities.find((x) => x.id === a.liabilityId) : undefined;
  const noa = a.noaDocId ? db.documents.find((d) => d.id === a.noaDocId) : undefined;
  return (
    <section className="grid gap-4 border border-ok-line bg-ok-bg p-5 text-ok-fg sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-serif text-xl">Assessed {o.basis === "AS_FILED" ? "as filed" : "with adjustments"}</h2>
        {noa ? <DocLink doc={noa}>Open the Notice of Assessment</DocLink> : null}
      </div>
      <dl className="grid gap-x-8 gap-y-3 text-fg sm:grid-cols-3">
        <div><dt className="text-[13px] text-muted">Assessed tax</dt><dd className="num font-serif text-xl">{formatMoney(o.assessedTaxMinor)}</dd></div>
        <div><dt className="text-[13px] text-muted">Balance</dt><dd className="num font-serif text-xl">{formatMoney(o.balanceMinor)}</dd></div>
        <div><dt className="text-[13px] text-muted">Payment</dt><dd className="pt-1">{l ? <PaymentBadge status={liabilityStatus(db, l)} /> : "Nothing to pay"}</dd></div>
      </dl>
      <p className="text-sm text-fg">{o.summary}</p>
      {a.adjustments.length ? (
        <ul className="grid gap-1 text-sm text-fg">
          {a.adjustments.map((x) => <li key={x.id}>{x.label}: {x.kind === "INCOME" ? "chargeable income" : "TDS credit"} {x.amountMinor > 0 ? "+" : "−"}{formatMoney(Math.abs(x.amountMinor))}</li>)}
        </ul>
      ) : null}
      <p className="text-xs text-fg-2">Issued {formatDate(o.at)} by {userName(db, o.by)}. {o.balanceMinor > 0 ? `Payable by ${formatDate(o.paymentDueDate)}. ` : ""}Objection period ends {formatDate(o.objectionDueDate)}.</p>
    </section>
  );
}

// ---------- The return itself ----------

function FullReturn({ db, a }: { db: Db; a: Assessment }) {
  const [open, setOpen] = useState(false);
  const ret = returnFor(db, a)!;
  return (
    <section className="grid gap-4">
      <button type="button" className="flex w-fit items-center gap-2 text-sm font-medium text-brand-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden="true" /> {open ? "Hide" : "Show"} the full return as filed
      </button>
      {open ? (
        a.returnKind === "INDIVIDUAL" && "taxpayerId" in ret ? (
          <>
            <FiledDeclarations db={db} ret={ret} />
            <CalcBreakdown snapshot={ret.calculation} title="Calculation as filed" />
          </>
        ) : "companyId" in ret ? (
          <CorporateReturnDetail db={db} ret={ret} staffView />
        ) : null
      ) : null}
    </section>
  );
}

// ---------- Side panels: taxpayer, notes, messages, to-do, history ----------

function TaxpayerCard({ db, a }: { db: Db; a: Assessment }) {
  const t = a.owner.kind === "INDIVIDUAL" ? db.taxpayers.find((x) => x.id === a.owner.id) : undefined;
  const c = a.owner.kind === "COMPANY" ? db.companies.find((x) => x.id === a.owner.id) : undefined;
  const rows: [string, ReactNode][] = t
    ? [["TIN", t.tin], ["Category", t.category === "CITIZEN" ? "Bhutanese citizen" : `Foreign national (${t.nationality})`], ["Identifier", maskId(t.identifierValue)], ["Residency", t.residencyStatus.toLowerCase().replace("_", " ")], ["Phone", t.phone], ["Email", t.email]]
    : c
      ? [["UEN", c.uen], ["Type", c.type === "SOLE_PROPRIETORSHIP" ? "Sole proprietorship" : "Company"], ["Sector", c.sector], ["Representative", c.representatives.map((r) => `${r.name}, ${r.phone}`).join("; ")]]
      : [];
  return (
    <div className="grid gap-3 border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">{t ? "Taxpayer" : "Company"}</h2>
        <Link to={`/gmca/taxpayers/${a.owner.kind}/${a.owner.id}`} className="text-sm text-brand-ink underline-offset-4 hover:underline">Full record</Link>
      </div>
      <dl className="grid gap-2 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[7rem_1fr] gap-2">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function SidePanels({ db, a, mine }: { db: Db; a: Assessment; mine: boolean }) {
  const [tab, setTab] = useState<"NOTES" | "MESSAGES" | "HISTORY">("NOTES");
  const unread = db.conversations.filter((c) => c.assessmentId === a.id).length;
  return (
    <div className="grid gap-4 border border-line bg-surface p-5">
      <Tabs
        label="Case tools"
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "NOTES", label: <>Notes <span className="text-muted">{a.notes.length}</span></> },
          { key: "MESSAGES", label: <>Messages <span className="text-muted">{unread}</span></> },
          { key: "HISTORY", label: "History" }
        ]}
      >
        {tab === "NOTES" ? <CaseNotes db={db} a={a} mine={mine} /> : tab === "MESSAGES" ? <CaseMessages db={db} a={a} /> : <CaseHistory db={db} a={a} />}
      </Tabs>
    </div>
  );
}

function CaseNotes({ db, a, mine }: { db: Db; a: Assessment; mine: boolean }) {
  const actor = useActor();
  const run = useRun();
  const [adding, setAdding] = useState<"NOTE" | "TODO" | null>(null);
  const [text, setText] = useState("");
  const todos = db.officerTasks.filter((t) => t.ownerId === actor.id && t.assessmentId === a.id);
  return (
    <div className="grid gap-5">
      <div className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Case notes <span className="text-muted">{a.notes.length}</span></h3>
          <Button size="sm" variant="secondary" onClick={() => setAdding("NOTE")}><Plus /> Add</Button>
        </div>
        {a.notes.length ? (
          <ul className="grid gap-3">
            {[...a.notes].reverse().map((n) => (
              <li key={n.id} className="border-l-2 border-line pl-3 text-sm">
                <p className="whitespace-pre-line">{n.text}</p>
                <p className="text-xs text-muted">{userName(db, n.by)}, {formatDateTime(n.at)}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">No notes. Officers see case notes; taxpayers never do.</p>}
      </div>
      {mine ? (
        <div className="grid gap-3 border-t border-line-soft pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">My to-dos for this case <span className="text-muted">{todos.filter((t) => !t.done).length}</span></h3>
            <Button size="sm" variant="secondary" onClick={() => setAdding("TODO")}><Plus /> Add</Button>
          </div>
          <TodoList db={db} tasks={todos} />
        </div>
      ) : null}
      <Modal
        open={adding === "NOTE"}
        onClose={() => setAdding(null)}
        title="New case note"
        footer={<><Button variant="secondary" onClick={() => setAdding(null)}>Cancel</Button><Button onClick={() => { if (run((d, ac) => addNote(d, ac, a.id, text), "Note added") !== undefined) { setText(""); setAdding(null); } }}>Save note</Button></>}
      >
        <TextArea label="Note" rows={5} value={text} onChange={(e) => setText(e.target.value)} hint="Seen by GMCA tax officers only, never the taxpayer. It also shows on the taxpayer's record." />
      </Modal>
      {adding === "TODO" ? <TodoDialog db={db} preset={`CASE:${a.id}`} onClose={() => setAdding(null)} /> : null}
    </div>
  );
}

function CaseMessages({ db, a }: { db: Db; a: Assessment }) {
  const actor = useActor();
  const run = useRun();
  const staff = db.conversations.find((c) => c.kind === "STAFF" && c.assessmentId === a.id && c.staffIds.includes(actor.id));
  const taxpayer = db.conversations.find((c) => c.kind === "TAXPAYER" && c.assessmentId === a.id);
  const colleagues = db.users.filter((u) => u.role === "ASSESSOR" && u.status === "ACTIVE" && u.id !== actor.id);
  const [to, setTo] = useState(colleagues[0]?.id ?? "");
  const [staffText, setStaffText] = useState("");
  const [tpText, setTpText] = useState("");
  const { name, reference } = caseLabel(db, a);
  return (
    <div className="grid gap-6">
      <div className="grid gap-2">
        <h3 className="text-sm font-medium">With a colleague</h3>
        {staff ? (
          <ConversationThread db={db} conv={staff} staffView compact />
        ) : (
          <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (run((d, ac) => startConversation(d, ac, { kind: "STAFF", subject: `${name} · ${reference}`, staffIds: [to], assessmentId: a.id, text: staffText }), "Message sent") !== undefined) setStaffText(""); }}>
            <SelectField label="To" value={to} onChange={(e) => setTo(e.target.value)}>
              {colleagues.map((u) => <option key={u.id} value={u.id}>{u.name}{u.title ? `, ${u.title}` : ""}</option>)}
            </SelectField>
            <TextArea label="Message" rows={2} value={staffText} onChange={(e) => setStaffText(e.target.value)} hint="Not visible to the taxpayer." />
            <div><Button size="sm" type="submit" variant="secondary">Send</Button></div>
          </form>
        )}
      </div>
      <div className="grid gap-2 border-t border-line-soft pt-4">
        <h3 className="text-sm font-medium">With the taxpayer</h3>
        {taxpayer ? (
          <ConversationThread db={db} conv={taxpayer} staffView compact />
        ) : (
          <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (run((d, ac) => startConversation(d, ac, { kind: "TAXPAYER", subject: `Your ${a.year} return`, owner: a.owner, assessmentId: a.id, text: tpText }), "Message sent to the taxpayer") !== undefined) setTpText(""); }}>
            <TextArea label="Message" rows={2} value={tpText} onChange={(e) => setTpText(e.target.value)} hint="For questions and updates. To ask for documents formally, use Ask the taxpayer." />
            <div><Button size="sm" type="submit" variant="secondary">Send to taxpayer</Button></div>
          </form>
        )}
      </div>
    </div>
  );
}

function CaseHistory({ db, a }: { db: Db; a: Assessment }) {
  const requests = db.infoRequests.filter((r) => r.assessmentId === a.id).map((r) => r.id);
  const trail = db.audit.filter((e) => e.entityId === a.id || e.entityId === a.returnId || requests.includes(e.entityId));
  return (
    <ol className="grid gap-3">
      {trail.map((e) => (
        <li key={e.id} className="grid gap-0.5 border-l-2 border-line pl-3 text-sm">
          <span>{e.summary}</span>
          <span className="text-xs text-muted">{e.actorName}, {formatDateTime(e.at)}</span>
        </li>
      ))}
    </ol>
  );
}
