import { Download, Search } from "lucide-react";
import { useState } from "react";
import { Link, navigate, useDb, useDocumentTitle, useRun } from "../../app/core";
import type { Assessment, Db, Liability, OwnerRef, Payment, ResidencyStatus, TaxDocument } from "../../domain/types";
import { setResidency } from "../../services/admin";
import { formatDate, formatDateTime, formatPeriod, maskId } from "../../lib/format";
import { formatMoney } from "../../lib/money";
import { cn } from "../../lib/utils";
import { caseLabel, returnFor } from "../../services/assessment";
import { CATEGORY_LABEL } from "../../services/documents";
import { stageOf } from "../../services/officerWork";
import { liabilityStatus, outstanding } from "../../services/payments";
import { Button } from "../../shared/gmc/Button";
import { SelectField, TextArea } from "../../shared/gmc/Form";
import { Alert, StatusBadge } from "../../shared/gmc/Layout";
import { DataTable } from "../../shared/gmc/Table";
import { DocumentTable, Forbidden, PaymentHistoryTable } from "../shared/TaxpayerShared";
import { assessmentLabel, DocLink, KeyValue, MetricStrip, PageHeader, PaymentBadge, paymentLabel, Section, SubmissionBadge, Tabs, ownerName, userName } from "../shared/ui";
import { StageBadge, TaxpayerWork } from "./OfficerPages";

type CaseRow = { a: Assessment; name: string; reference: string; submittedAt?: string; openRequest: boolean; paymentStatus?: ReturnType<typeof liabilityStatus> };

function caseRows(db: Db): CaseRow[] {
  return db.assessments
    .map((a) => {
      const r = returnFor(db, a);
      const { name, reference } = caseLabel(db, a);
      const l = a.liabilityId ? db.liabilities.find((x) => x.id === a.liabilityId) : undefined;
      return { a, name, reference, submittedAt: r?.submittedAt, openRequest: db.infoRequests.some((q) => q.assessmentId === a.id && q.status === "OPEN"), paymentStatus: l ? liabilityStatus(db, l) : undefined };
    })
    .sort((x, y) => (y.submittedAt ?? "").localeCompare(x.submittedAt ?? ""));
}

function CaseTable({ db, rows, caption }: { db: Db; rows: CaseRow[]; caption: string }) {
  return (
    <DataTable
      caption={caption}
      rows={rows}
      rowKey={(r) => r.a.id}
      onRowClick={(r) => navigate(`/gmca/cases/${r.a.id}`)}
      minWidth="64rem"
      empty="No returns match these filters."
      columns={[
        { key: "ref", header: "Return", cell: (r) => <Link className="font-medium text-brand-ink underline-offset-4 hover:underline" to={`/gmca/cases/${r.a.id}`}>{r.reference}</Link> },
        { key: "who", header: "Taxpayer", cell: (r) => <span className="grid"><span>{r.name}</span><span className="text-xs text-muted">{r.a.returnKind === "INDIVIDUAL" ? "Individual" : "Corporate"} · {r.a.year}</span></span> },
        { key: "sub", header: "Submitted", cell: (r) => formatDate(r.submittedAt, "short") },
        { key: "status", header: "Stage", cell: (r) => <StageBadge stage={stageOf(r.a)} /> },
        { key: "who2", header: "Tax officer", cell: (r) => userName(db, r.a.assignedTo) },
        { key: "pay", header: "Payment", cell: (r) => (r.paymentStatus ? <PaymentBadge status={r.paymentStatus} /> : <span className="text-muted">—</span>) }
      ]}
    />
  );
}

// ---------- Taxpayers ----------

export function TaxpayersPage() {
  useDocumentTitle("Taxpayers & companies");
  const db = useDb();
  const [q, setQ] = useState("");
  const match = (s: string) => !q || s.toLowerCase().includes(q.toLowerCase());
  const base = "/gmca/taxpayers";
  const [tab, setTab] = useState<"INDIVIDUAL" | "COMPANY">("INDIVIDUAL");
  const people = db.taxpayers.filter((t) => match(`${t.fullName} ${t.tin}`));
  const companies = db.companies.filter((c) => match(`${c.name} ${c.uen}`));
  return (
    <>
      <PageHeader title="Taxpayers & companies" lead="Registered individuals and companies. Identifiers are masked in lists. Open a record to see its returns and payments, or to record tax residency." />
      <div className="relative max-w-sm">
        <label htmlFor="tq" className="sr-only">Search</label>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3 size-4 text-muted" />
        <input id="tq" className="control pl-9" placeholder="Search name, TIN or UEN" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <Tabs label="Taxpayer type" value={tab} onChange={setTab} tabs={[{ key: "INDIVIDUAL", label: <>Individuals <span className="text-muted">{people.length}</span></> }, { key: "COMPANY", label: <>Companies <span className="text-muted">{companies.length}</span></> }]}>
        {tab === "INDIVIDUAL" ? (
        <DataTable
          caption="Individuals"
          rows={people}
          rowKey={(t) => t.id}
          onRowClick={(t) => navigate(`${base}/INDIVIDUAL/${t.id}`)}
          minWidth="52rem"
          columns={[
            { key: "n", header: "Name", cell: (t) => <Link className="text-brand-ink underline-offset-4 hover:underline" to={`${base}/INDIVIDUAL/${t.id}`}>{t.fullName}</Link> },
            { key: "t", header: "TIN", cell: (t) => t.tin },
            { key: "c", header: "Category", cell: (t) => (t.category === "CITIZEN" ? "Citizen" : `Foreign (${t.nationality})`) },
            { key: "r", header: "Residency", cell: (t) => t.residencyStatus.replace("_", " ").toLowerCase() },
            { key: "f", header: "Returns filed", align: "right", cell: (t) => db.individualReturns.filter((r) => r.taxpayerId === t.id && r.submissionStatus === "SUBMITTED").length }
          ]}
        />
        ) : (
        <DataTable
          caption="Companies"
          rows={companies}
          rowKey={(c) => c.id}
          onRowClick={(c) => navigate(`${base}/COMPANY/${c.id}`)}
          minWidth="52rem"
          columns={[
            { key: "n", header: "Name", cell: (c) => <Link className="text-brand-ink underline-offset-4 hover:underline" to={`${base}/COMPANY/${c.id}`}>{c.name}</Link> },
            { key: "u", header: "UEN", cell: (c) => c.uen },
            { key: "t", header: "Type", cell: (c) => (c.type === "SOLE_PROPRIETORSHIP" ? "Sole proprietorship" : "Company") },
            { key: "e", header: "Employees", align: "right", cell: (c) => db.employees.filter((e) => e.companyId === c.id && e.status !== "LEFT").length },
            { key: "d", header: "Declarations filed", align: "right", cell: (c) => db.monthlyDeclarations.filter((d) => d.companyId === c.id && d.submissionStatus === "SUBMITTED").length }
          ]}
        />
        )}
      </Tabs>
    </>
  );
}

/** Taxpayer record for tax officers, with the residency determination for individuals. */
export function OfficerTaxpayerDetail({ kind, id }: { kind: string; id: string }) {
  const db = useDb();
  const run = useRun();
  const t = kind === "INDIVIDUAL" ? db.taxpayers.find((x) => x.id === id) : undefined;
  const [status, setStatus] = useState<ResidencyStatus>(t?.residencyStatus ?? "NOT_DETERMINED");
  // Demo: a basis is filled in.
  const [reason, setReason] = useState("Days present in GMC during the year checked against the Immigration System.");
  const slot = t ? (
    <Section title="Tax residency" description="Recorded by GMCA. For Bhutanese citizens it decides between the bands (resident) and 0% (not resident). Foreign nationals pay 0% until 31 December 2030 whatever their residency (Income Tax Act 2025, s.43).">
      <form
        className="grid max-w-2xl gap-4 border border-line bg-surface p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (run((d, a) => setResidency(d, a, t.id, status, reason), "Residency recorded") !== undefined) setReason("");
        }}
      >
        <SelectField label="Residency status" value={status} onChange={(e) => setStatus(e.target.value as ResidencyStatus)}>
          <option value="NOT_DETERMINED">Not determined</option>
          <option value="RESIDENT">Resident</option>
          <option value="NON_RESIDENT">Non-resident</option>
        </SelectField>
        <TextArea label="Basis for the determination" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} hint="Recorded in the audit log. GMCA's residency rules are still to be confirmed." />
        <div><Button type="submit">Record residency</Button></div>
      </form>
    </Section>
  ) : null;
  return <TaxpayerDetail kind={kind} id={id} adminSlot={slot} />;
}

function TaxpayerDetail({ kind, id, adminSlot }: { kind: string; id: string; adminSlot?: React.ReactNode }) {
  const db = useDb();
  const owner: OwnerRef | null = kind === "INDIVIDUAL" ? { kind: "INDIVIDUAL", id } : kind === "COMPANY" ? { kind: "COMPANY", id } : null;
  const name = owner ? ownerName(db, owner) : "";
  useDocumentTitle(name || "Taxpayer");
  if (!owner) return <Forbidden />;
  const t = owner.kind === "INDIVIDUAL" ? db.taxpayers.find((x) => x.id === id) : undefined;
  const c = owner.kind === "COMPANY" ? db.companies.find((x) => x.id === id) : undefined;
  if (!t && !c) return <Forbidden />;
  const cases = caseRows(db).filter((r) => r.a.owner.kind === owner.kind && r.a.owner.id === owner.id);
  const liabilities = db.liabilities.filter((l) => l.owner.kind === owner.kind && l.owner.id === owner.id);
  const payments = db.payments.filter((p) => liabilities.some((l) => l.id === p.liabilityId));
  return (
    <>
      <PageHeader title={name} lead={t ? `${t.tin} · ${t.category === "CITIZEN" ? "Bhutanese citizen" : `Foreign national (${t.nationality})`}` : `${c!.uen} · ${c!.sector}`} back={{ to: "/gmca/taxpayers", label: "Taxpayers & companies" }} />
      <div className="panel p-5">
        {t ? (
          <KeyValue rows={[{ label: "Identifier", value: `${t.identifierType.replace("_", " ").toLowerCase()} ${maskId(t.identifierValue)}` }, { label: "Date of birth", value: formatDate(t.dateOfBirth) }, { label: "Email", value: t.email }, { label: "Phone", value: t.phone }, { label: "Residency", value: t.residencyStatus.replace("_", " ").toLowerCase() }, { label: "Registered", value: formatDate(t.registeredAt) }]} />
        ) : (
          <KeyValue rows={[{ label: "Type", value: c!.type === "SOLE_PROPRIETORSHIP" ? "Sole proprietorship" : "Company" }, { label: "Address", value: c!.registeredAddress }, { label: "Representatives", value: c!.representatives.map((r) => `${r.name} (${r.designation})`).join(", ") }, { label: "Incentive", value: db.incentives.filter((i) => i.companyId === c!.id && i.status === "ACTIVE").map((i) => `${i.ratePct}% (${i.approvalReference})`).join(", ") || "None" }]} />
        )}
      </div>
      <TaxpayerWork owner={owner} />
      {adminSlot}
      <Section title="Returns">
        <CaseTable db={db} rows={cases} caption="Returns" />
      </Section>
      {c ? (
        <Section title="Monthly declarations">
          <DataTable caption="Declarations" rows={db.monthlyDeclarations.filter((d) => d.companyId === c.id).sort((a, b) => b.period.localeCompare(a.period))} rowKey={(d) => d.id} columns={[{ key: "p", header: "Month", cell: (d) => formatPeriod(d.period) }, { key: "r", header: "Reference", cell: (d) => d.reference ?? "—" }, { key: "n", header: "Employees", align: "right", cell: (d) => d.lines.length }, { key: "t", header: "Total", align: "right", cell: (d) => formatMoney(d.calculation?.balanceMinor ?? 0) }, { key: "s", header: "Filing", cell: (d) => <SubmissionBadge status={d.submissionStatus} /> }, { key: "pay", header: "Payment", cell: (d) => { const l = db.liabilities.find((x) => x.id === d.liabilityId); if (!l) return <span className="text-muted">—</span>; const ev = db.payments.find((p) => p.liabilityId === l.id && p.method === "EVIDENCE"); const doc = ev?.evidenceDocId ? db.documents.find((x) => x.id === ev.evidenceDocId) : undefined; return ev ? <span className="grid gap-0.5"><StatusBadge tone="review">Paid · evidence to verify</StatusBadge>{doc ? <DocLink doc={doc}>{ev.bankTransactionRef}</DocLink> : null}</span> : <PaymentBadge status={liabilityStatus(db, l)} />; } }]} />
        </Section>
      ) : null}
      <Section title="Payments">
        <PaymentHistoryTable db={db} payments={payments} />
      </Section>
    </>
  );
}

// ---------- Payments and reconciliation ----------

export function GmcaPaymentsPage() {
  useDocumentTitle("Payments & liabilities");
  const db = useDb();
  const [status, setStatus] = useState("ALL");
  const rows = db.liabilities.map((l) => ({ l, status: liabilityStatus(db, l) })).filter((r) => status === "ALL" || r.status === status).sort((a, b) => b.l.createdAt.localeCompare(a.l.createdAt));
  const payments = [...db.payments].sort((a, b) => b.initiatedAt.localeCompare(a.initiatedAt));
  const confirmed = payments.filter((p) => p.status === "SUCCESS");
  const matched = confirmed.filter((p) => p.bankTransactionRef && db.integrationEvents.some((e) => e.provider === "DK_BANK" && e.reference === p.bankTransactionRef));
  return (
    <>
      <PageHeader title="Payments & outstanding liabilities" lead="Payment status is tracked separately from filing and assessment." />
      <MetricStrip
        items={[
          { label: "Collected", value: formatMoney(confirmed.reduce((s, p) => s + p.amountMinor, 0)) },
          { label: "Outstanding", value: formatMoney(db.liabilities.reduce((s, l) => s + outstanding(l), 0)) },
          { label: "Pending with bank", value: payments.filter((p) => p.status === "PENDING").length },
          { label: "Reconciled", value: `${matched.length} of ${confirmed.length}`, hint: "Confirmed payments matched to a bank event" }
        ]}
      />
      <Section title="Liabilities" actions={<SelectField label="Payment status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-48"><option value="ALL">All</option>{(["UNPAID", "PENDING", "PARTIALLY_PAID", "PAID", "FAILED"] as const).map((s) => <option key={s} value={s}>{paymentLabel(s)}</option>)}</SelectField>}>
        <DataTable
          caption="Liabilities"
          rows={rows}
          rowKey={(r) => r.l.id}
          onRowClick={(r) => navigate(`/gmca/payments/${r.l.id}`)}
          minWidth="56rem"
          columns={[
            { key: "r", header: "Reference", cell: (r) => <Link className="font-medium text-brand-ink underline-offset-4 hover:underline" to={`/gmca/payments/${r.l.id}`}>{r.l.reference}</Link> },
            { key: "w", header: "Taxpayer", cell: (r) => ownerName(db, r.l.owner) },
            { key: "d", header: "For", cell: (r) => r.l.description },
            { key: "a", header: "Amount", align: "right", cell: (r) => formatMoney(r.l.amountMinor) },
            { key: "o", header: "Outstanding", align: "right", cell: (r) => formatMoney(outstanding(r.l)) },
            { key: "s", header: "Status", cell: (r) => <PaymentBadge status={r.status} /> }
          ]}
        />
      </Section>
      <Section title="Reconciliation" description="Each confirmed payment is matched to its DK Bank settlement event by transaction reference.">
        <DataTable
          caption="Reconciliation"
          rows={payments.slice(0, 40)}
          rowKey={(p) => p.id}
          onRowClick={(p) => navigate(`/gmca/payments/${p.liabilityId}`)}
          minWidth="56rem"
          columns={[
            { key: "d", header: "Date", cell: (p) => formatDateTime(p.initiatedAt) },
            { key: "w", header: "Taxpayer", cell: (p) => { const l = db.liabilities.find((x) => x.id === p.liabilityId); return l ? ownerName(db, l.owner) : "—"; } },
            { key: "a", header: "Amount", align: "right", cell: (p) => formatMoney(p.amountMinor) },
            { key: "b", header: "Bank reference", cell: (p) => <span className="num text-xs">{p.bankTransactionRef ?? p.intentReference}</span> },
            { key: "s", header: "Status", cell: (p) => p.status.toLowerCase() },
            { key: "m", header: "Match", cell: (p) => (p.status === "SUCCESS" ? (matched.includes(p) ? <StatusBadge tone="approved">Matched</StatusBadge> : <StatusBadge tone="rejected">Unmatched</StatusBadge>) : <span className="text-muted">—</span>) }
          ]}
        />
      </Section>
    </>
  );
}

const SOURCE_LABEL: Record<Liability["source"], string> = {
  INDIVIDUAL_SELF_ASSESSMENT: "Individual return (tax due on filing)",
  INDIVIDUAL_ASSESSMENT: "Individual assessment",
  CORPORATE_ASSESSMENT: "Corporate assessment",
  MONTHLY_DECLARATION: "Monthly TDS & Health declaration"
};

/** One liability: what it is for, who owes it, every payment attempt and how each was reconciled. */
export function LiabilityDetail({ id }: { id: string }) {
  const db = useDb();
  const l = db.liabilities.find((x) => x.id === id);
  useDocumentTitle(l ? `Liability ${l.reference}` : "Liability");
  if (!l) return <Forbidden />;
  const status = liabilityStatus(db, l);
  const payments = db.payments.filter((p) => p.liabilityId === l.id).sort((a, b) => b.initiatedAt.localeCompare(a.initiatedAt));
  const isMatched = (p: Payment) => !!p.bankTransactionRef && db.integrationEvents.some((e) => e.provider === "DK_BANK" && e.reference === p.bankTransactionRef);
  const caseId = l.source === "INDIVIDUAL_ASSESSMENT" || l.source === "CORPORATE_ASSESSMENT" ? l.sourceId : l.source === "INDIVIDUAL_SELF_ASSESSMENT" ? db.assessments.find((a) => a.returnId === l.sourceId)?.id : undefined;
  const decl = l.source === "MONTHLY_DECLARATION" ? db.monthlyDeclarations.find((d) => d.id === l.sourceId) : undefined;
  const ownerPath = `/gmca/taxpayers/${l.owner.kind}/${l.owner.id}`;
  const evidence = payments.filter((p) => p.method === "EVIDENCE");
  return (
    <>
      <PageHeader title={l.reference} lead={`${l.description} · ${ownerName(db, l.owner)}`} back={{ to: "/gmca/payments", label: "Payments & liabilities" }} />
      <div className="flex flex-wrap items-center gap-2">
        <PaymentBadge status={status} />
        {evidence.length ? <StatusBadge tone="review">Paid in DK Bank · evidence to verify</StatusBadge> : null}
      </div>
      <MetricStrip
        items={[
          { label: "Amount due", value: formatMoney(l.amountMinor, l.currency) },
          { label: "Paid", value: formatMoney(l.paidMinor, l.currency) },
          { label: "Outstanding", value: formatMoney(outstanding(l), l.currency) },
          { label: "Payment attempts", value: payments.length, hint: `${payments.filter((p) => p.status === "SUCCESS").length} confirmed` }
        ]}
      />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section title="Liability">
          <div className="panel p-5">
            <KeyValue
              rows={[
                { label: "Taxpayer", value: <Link className="text-brand-ink underline-offset-4 hover:underline" to={ownerPath}>{ownerName(db, l.owner)}</Link> },
                { label: "Raised from", value: SOURCE_LABEL[l.source] },
                { label: "For", value: l.description },
                { label: "Raised on", value: formatDate(l.createdAt) },
                ...(decl ? [{ label: "Declaration", value: `${decl.reference ?? "—"} · ${formatPeriod(decl.period)} · ${decl.lines.length} employees` }] : [])
              ]}
            />
          </div>
        </Section>
        <Section title="Next step">
          <div className="grid content-start gap-3 border border-line bg-surface p-5 text-sm">
            {status === "PAID" ? <p>Paid in full. Check the bank reference on each payment below against the DK Bank settlement report.</p> : status === "PENDING" ? <p>DK Bank hasn't confirmed a payment yet. It updates here when the bank answers.</p> : <p>{formatMoney(outstanding(l), l.currency)} is still owed. The taxpayer can pay it from their Payments page.</p>}
            {evidence.length ? <p>The taxpayer paid in DK Bank before submitting and uploaded the receipt. Check the receipt below against the bank statement.</p> : null}
            <div className="flex flex-wrap gap-3">
              {caseId ? <Button size="sm" variant="secondary" onClick={() => navigate(`/gmca/cases/${caseId}`)}>Open the return</Button> : null}
              <Button size="sm" variant="secondary" onClick={() => navigate(ownerPath)}>Open taxpayer record</Button>
            </div>
          </div>
        </Section>
      </div>
      <Section title="Payments" description="Every attempt, including declined and pending ones.">
        <DataTable
          caption="Payment attempts"
          rows={payments}
          rowKey={(p) => p.id}
          minWidth="56rem"
          empty="No payment has been made yet."
          columns={[
            { key: "d", header: "Date", cell: (p) => formatDateTime(p.initiatedAt) },
            { key: "a", header: "Amount", align: "right", cell: (p) => formatMoney(p.amountMinor, p.currency) },
            { key: "m", header: "Method", cell: (p) => (p.method === "EVIDENCE" ? "Paid in DK Bank, receipt uploaded" : "DK Bank through the portal") },
            { key: "b", header: "Bank reference", cell: (p) => <span className="num text-xs">{p.bankTransactionRef ?? p.intentReference}</span> },
            { key: "s", header: "Status", cell: (p) => <StatusBadge tone={p.status === "SUCCESS" ? "approved" : p.status === "FAILED" ? "rejected" : "action"}>{p.status === "SUCCESS" ? "Confirmed" : p.status === "FAILED" ? `Declined${p.failureReason ? `: ${p.failureReason}` : ""}` : "Pending"}</StatusBadge> },
            { key: "r", header: "Reconciliation", cell: (p) => (p.status !== "SUCCESS" ? <span className="text-muted">—</span> : p.method === "EVIDENCE" ? <StatusBadge tone="review">To verify</StatusBadge> : isMatched(p) ? <StatusBadge tone="approved">Matched</StatusBadge> : <StatusBadge tone="rejected">Unmatched</StatusBadge>) },
            { key: "doc", header: "Document", cell: (p) => { const doc = db.documents.find((x) => x.id === (p.evidenceDocId ?? p.receiptDocId)); return doc ? <DocLink doc={doc}>{p.method === "EVIDENCE" ? "Payment receipt" : "Receipt"}</DocLink> : <span className="text-muted">—</span>; } }
          ]}
        />
      </Section>
    </>
  );
}

// ---------- Documents ----------

export function GmcaDocumentsPage() {
  useDocumentTitle("Documents & correspondence");
  const db = useDb();
  const [cat, setCat] = useState("ALL");
  const docs = db.documents.filter((d) => cat === "ALL" || d.category === cat);
  return (
    <>
      <PageHeader title="Documents & correspondence" lead="The shared document repository: taxpayer uploads and everything GMCA has issued." />
      <SelectField label="Type" value={cat} onChange={(e) => setCat(e.target.value)} className="w-72">
        <option value="ALL">All types</option>
        {Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </SelectField>
      <DocumentTable db={db} docs={docs.slice(0, 200)} showOwner />
      {docs.length > 200 ? <p className="text-sm text-muted">Showing the latest 200 of {docs.length}.</p> : null}
    </>
  );
}

// ---------- Reports ----------

function csv(rows: (string | number)[][]) {
  return rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function ReportsPage() {
  useDocumentTitle("Reports");
  const db = useDb();
  const [year, setYear] = useState(String(db.config.currentFilingYear));
  const y = Number(year);
  const filedInd = new Set(db.individualReturns.filter((r) => r.year === y && r.submissionStatus === "SUBMITTED").map((r) => r.taxpayerId));
  const nonFilers = db.taxpayers.filter((t) => !filedInd.has(t.id));
  const assessors = db.users.filter((u) => u.role === "ASSESSOR");
  const reports = [
    {
      key: "filing",
      title: "Filing activity",
      rows: [["Return", "Taxpayer", "Year", "Submitted", "Assessment"], ...db.assessments.filter((a) => a.year === y).map((a) => { const r = returnFor(db, a); return [caseLabel(db, a).reference, caseLabel(db, a).name, a.year, r?.submittedAt?.slice(0, 10) ?? "", assessmentLabel(a.status)]; })]
    },
    { key: "nonfilers", title: "Non-filers / outstanding returns", rows: [["Taxpayer", "TIN", "Category"], ...nonFilers.map((t) => [t.fullName, t.tin, t.category])] },
    { key: "workload", title: "Assessment workload", rows: [["Tax officer", "Open", "Completed"], ...assessors.map((u) => [u.name, db.assessments.filter((a) => a.assignedTo === u.id && a.status !== "COMPLETED").length, db.assessments.filter((a) => a.assignedTo === u.id && a.status === "COMPLETED").length]), ["Not assigned", db.assessments.filter((a) => !a.assignedTo).length, 0]] },
    { key: "collected", title: "Payments collected", rows: [["Date", "Taxpayer", "Liability", "Amount", "Bank reference"], ...db.payments.filter((p) => p.status === "SUCCESS" && p.settledAt?.startsWith(year)).map((p) => { const l = db.liabilities.find((x) => x.id === p.liabilityId)!; return [p.settledAt!.slice(0, 10), ownerName(db, l.owner), l.reference, (p.amountMinor / 100).toFixed(2), p.bankTransactionRef ?? ""]; })] },
    { key: "outstanding", title: "Outstanding liabilities", rows: [["Liability", "Taxpayer", "For", "Outstanding", "Status"], ...db.liabilities.filter((l) => outstanding(l) > 0).map((l) => [l.reference, ownerName(db, l.owner), l.description, (outstanding(l) / 100).toFixed(2), paymentLabel(liabilityStatus(db, l))])] },
    { key: "taxpayers", title: "Taxpayer and company list", rows: [["Name", "Identifier", "Type"], ...db.taxpayers.map((t) => [t.fullName, t.tin, t.category === "CITIZEN" ? "Individual (citizen)" : "Individual (foreign)"]), ...db.companies.map((c) => [c.name, c.uen, c.type === "SOLE_PROPRIETORSHIP" ? "Sole proprietorship" : "Company"])] }
  ];
  const [open, setOpen] = useState("filing");
  const current = reports.find((r) => r.key === open)!;
  return (
    <>
      <PageHeader title="Reports" lead="Filter by financial year and export to CSV. Late-filing reports need deadline rules, which are not configured yet." />
      <div className="flex flex-wrap items-end gap-3">
        <SelectField label="Financial year" value={year} onChange={(e) => setYear(e.target.value)} className="w-40">
          {[db.config.currentFilingYear, db.config.currentFilingYear - 1].map((v) => <option key={v} value={v}>{v}</option>)}
        </SelectField>
      </div>
      <div className="grid gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <ul className="grid content-start gap-1" role="tablist" aria-label="Reports">
          {reports.map((r) => (
            <li key={r.key}>
              <button type="button" role="tab" aria-selected={open === r.key} onClick={() => setOpen(r.key)} className={cn("flex w-full items-center justify-between border px-3 py-2 text-left text-sm", open === r.key ? "border-brand-200 bg-brand-50 font-medium text-brand-ink" : "border-transparent text-fg-2 hover:bg-sunk")}>
                {r.title} <span className="num text-xs text-muted">{r.rows.length - 1}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="grid min-w-0 content-start gap-3" role="tabpanel">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-serif text-xl">{current.title}</h2>
            <Button size="sm" variant="secondary" onClick={() => download(`${current.key}-${year}.csv`, csv(current.rows))}>
              <Download /> Export CSV
            </Button>
          </div>
          <DataTable caption={current.title} rows={current.rows.slice(1).map((r, i) => ({ i, r }))} rowKey={(x) => String(x.i)} columns={current.rows[0]!.map((h, ci) => ({ key: String(ci), header: String(h), cell: (x: { r: (string | number)[] }) => String(x.r[ci]) }))} empty="No rows for this year." />
        </div>
      </div>
    </>
  );
}
