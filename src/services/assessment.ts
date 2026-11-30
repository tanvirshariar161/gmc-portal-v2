import { audit, nextId, nextReference, notify, ServiceError, type Actor } from "../domain/store";
import { canActOnAssessment, require, requireOwner } from "../domain/permissions";
import type { AdjustmentKind, Assessment, Db, InformationRequest, Liability } from "../domain/types";
import { activeIncentive, corporateTax, individualTax, ruleSetForYear } from "./calc";
import { classForCompany } from "./classification";
import { addDays, nowIso, today } from "./clock";
import { generateDocument } from "./documents";
import { checklistFor } from "./checklist";

/**
 * Assessment in two stages, following the GMC Income Tax Act 2025.
 *
 * 1. Checking the return: the officer works through the checking list. The platform checks what it
 *    can (identity, employer declarations, relief limits, the calculation); the officer confirms the
 *    rest. When something is missing the officer asks for it in writing (s.64) and waits.
 * 2. Making the assessment (s.72(2)): accept the return as filed, or assess with adjustments to the
 *    chargeable income or the TDS credit. The engine recalculates the tax under the rule set the
 *    return was filed with. The Notice of Assessment states the payment date (one month, s.85) and
 *    the objection period (30 days, or 2 months for a company, s.76(3)).
 *
 * A calculation never becomes an assessment on its own, and the taxpayer's declaration is never edited.
 */

export function getAssessment(d: Db, id: string) {
  const a = d.assessments.find((x) => x.id === id);
  if (!a) throw new ServiceError("Case not found.", "NOT_FOUND");
  return a;
}

export function returnFor(d: Db, a: Assessment) {
  return a.returnKind === "INDIVIDUAL" ? d.individualReturns.find((r) => r.id === a.returnId) : d.corporateReturns.find((r) => r.id === a.returnId);
}

export function caseLabel(d: Db, a: Assessment) {
  const name = a.owner.kind === "INDIVIDUAL" ? d.taxpayers.find((t) => t.id === a.owner.id)?.fullName : d.companies.find((c) => c.id === a.owner.id)?.name;
  return { name: name ?? "Unknown", reference: returnFor(d, a)?.reference ?? a.id };
}

function requireAct(actor: Actor, a: Assessment) {
  require(actor, "assessment.act");
  if (!canActOnAssessment(actor, a)) throw new ServiceError("Pick up this case before working on it.", "FORBIDDEN");
  if (a.status === "COMPLETED") throw new ServiceError("This assessment is completed and locked.", "CONFLICT");
}

const CHECKING: Assessment["status"][] = ["UNDER_REVIEW", "INFO_REQUIRED", "RESPONSE_RECEIVED"];

/**
 * A case can have several requests. It shows "response to review" while any answer is unread,
 * "waiting" while any request is open, and goes back to checking once all are closed.
 */
function syncRequestStatus(d: Db, a: Assessment) {
  if (!CHECKING.includes(a.status) && a.status !== "CHECKED") return;
  const reqs = d.infoRequests.filter((r) => r.assessmentId === a.id);
  if (reqs.some((r) => r.status === "RESPONDED")) a.status = "RESPONSE_RECEIVED";
  else if (reqs.some((r) => r.status === "OPEN")) a.status = "INFO_REQUIRED";
  else if (a.status !== "CHECKED") a.status = "UNDER_REVIEW";
  if (a.status !== "CHECKED") a.checkedAt = undefined;
}

export function assignToMe(d: Db, actor: Actor, id: string) {
  require(actor, "assessment.act");
  const a = getAssessment(d, id);
  if (a.status === "COMPLETED") throw new ServiceError("This assessment is already completed.", "CONFLICT");
  if (a.assignedTo && a.assignedTo !== actor.id) {
    const other = d.users.find((u) => u.id === a.assignedTo)?.name ?? "another officer";
    throw new ServiceError(`This case is assigned to ${other}.`, "CONFLICT");
  }
  a.assignedTo = actor.id;
  a.assignedAt = nowIso();
  if (a.status === "NOT_ASSIGNED") a.status = "ASSIGNED";
  audit(d, actor, "CASE_ASSIGNED", "Assessment", a.id, `${caseLabel(d, a).reference} picked up by ${actor.name}`);
}

/** Starts stage 1. The taxpayer sees "Under review". */
export function startReview(d: Db, actor: Actor, id: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status !== "ASSIGNED") return;
  a.status = "UNDER_REVIEW";
  audit(d, actor, "REVIEW_STARTED", "Assessment", a.id, `Checking started on ${caseLabel(d, a).reference}`);
  notify(d, { owner: a.owner }, "Your return is under review", `GMCA has started checking ${caseLabel(d, a).reference}.`);
}

export function addNote(d: Db, actor: Actor, id: string, text: string) {
  const a = getAssessment(d, id);
  require(actor, "assessment.act");
  if (!text.trim()) throw new ServiceError("Write a note first.");
  const note = { id: nextId(d, "NOTE"), by: actor.id, at: nowIso(), text: text.trim() };
  a.notes.push(note);
  audit(d, actor, "REVIEW_NOTE_ADDED", "Assessment", a.id, `Case note added to ${caseLabel(d, a).reference}`);
  return note;
}

// ---------- Stage 1: checking the return ----------

/** Records the officer's finding on one checking-list item. An issue needs a note saying what is wrong. */
export function recordCheck(d: Db, actor: Actor, id: string, key: string, result: "OK" | "ISSUE", note: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (!CHECKING.includes(a.status)) throw new ServiceError(a.status === "CHECKED" ? "Checking is finished. Reopen it to change a finding." : "Start checking the return first.");
  const item = checklistFor(d, a).find((x) => x.key === key);
  if (!item) throw new ServiceError("That item is not on this return's checking list.");
  if (result === "ISSUE" && !note.trim()) throw new ServiceError("Say what the issue is.");
  a.checks[key] = { result, note: note.trim(), by: actor.id, at: nowIso() };
  audit(d, actor, result === "OK" ? "CHECK_CONFIRMED" : "CHECK_ISSUE", "Assessment", a.id, `${caseLabel(d, a).reference} · ${item.title}: ${result === "OK" ? "confirmed" : `issue: ${note.trim()}`}`);
  return a.checks[key];
}

export function clearCheck(d: Db, actor: Actor, id: string, key: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (!CHECKING.includes(a.status)) throw new ServiceError("Reopen checking to change a finding.");
  delete a.checks[key];
}

/** Ends stage 1. Every item must be done and no request may be waiting for an answer. */
export function finishChecking(d: Db, actor: Actor, id: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status === "RESPONSE_RECEIVED") throw new ServiceError("Review the taxpayer's response first.");
  if (a.status === "INFO_REQUIRED") throw new ServiceError("A request to the taxpayer is still open. Wait for the answer, or withdraw the request.");
  if (a.status !== "UNDER_REVIEW") throw new ServiceError("Start checking the return first.");
  const left = checklistFor(d, a).filter((x) => !x.done);
  if (left.length) throw new ServiceError(`${left.length} item${left.length === 1 ? " is" : "s are"} still to check: ${left.map((x) => x.title.toLowerCase()).join("; ")}.`);
  a.status = "CHECKED";
  a.checkedAt = nowIso();
  audit(d, actor, "CHECKING_FINISHED", "Assessment", a.id, `Checking finished on ${caseLabel(d, a).reference}; ready to assess`);
}

/** Back to stage 1, for instance to ask the taxpayer for something after all. Adjustments are kept. */
export function reopenChecking(d: Db, actor: Actor, id: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status !== "CHECKED") return;
  a.status = "UNDER_REVIEW";
  a.checkedAt = undefined;
  audit(d, actor, "CHECKING_REOPENED", "Assessment", a.id, `Checking reopened on ${caseLabel(d, a).reference}`);
}

// ---------- Information requests and follow-ups (s.64) ----------

export function requestInformation(d: Db, actor: Actor, id: string, message: string, requiredDocuments: string[], dueDate?: string, checkKey?: string): InformationRequest {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status === "ASSIGNED") startReview(d, actor, id);
  if (!message.trim()) throw new ServiceError("Explain what you need from the taxpayer.");
  const due = dueDate || addDays(today(), d.config.informationRequestDays);
  if (due < today()) throw new ServiceError("The response due date can't be in the past.");
  const req: InformationRequest = {
    id: nextId(d, "AIR"),
    reference: nextReference(d, "AIR", today().slice(0, 4)),
    assessmentId: a.id,
    owner: a.owner,
    message: message.trim(),
    requiredDocuments: requiredDocuments.map((x) => x.trim()).filter(Boolean),
    dueDate: due,
    requestedBy: actor.id,
    requestedAt: nowIso(),
    checkKey,
    status: "OPEN",
    reminders: []
  };
  req.letterDocId = generateDocument(d, actor.id, "CORRESPONDENCE", `Request for Additional Information ${req.reference}`, a.owner, { kind: "INFO_REQUEST", id: req.id }).id;
  d.infoRequests.push(req);
  if (a.status === "CHECKED") a.status = "UNDER_REVIEW";
  syncRequestStatus(d, a);
  const { reference } = caseLabel(d, a);
  audit(d, actor, "INFO_REQUESTED", "InformationRequest", req.id, `Additional information requested on ${reference}, due ${due}`);
  notify(d, { owner: a.owner }, "Additional Information Required", `GMCA needs more information about ${reference} by ${due}.`, `/requests/${req.id}`);
  return req;
}

/** Follow-up on an open request. Optionally gives the taxpayer a new due date. */
export function sendReminder(d: Db, actor: Actor, requestId: string, newDueDate?: string) {
  const req = d.infoRequests.find((r) => r.id === requestId);
  if (!req) throw new ServiceError("Request not found.", "NOT_FOUND");
  requireAct(actor, getAssessment(d, req.assessmentId));
  if (req.status !== "OPEN") throw new ServiceError("Only a request still waiting for an answer can be followed up.", "CONFLICT");
  if (newDueDate && newDueDate < today()) throw new ServiceError("The new due date can't be in the past.");
  if (newDueDate) req.dueDate = newDueDate;
  req.reminders.push({ at: nowIso(), by: actor.id, dueDate: req.dueDate });
  audit(d, actor, "INFO_REMINDER_SENT", "InformationRequest", req.id, `Reminder sent for ${req.reference}, due ${req.dueDate}`);
  notify(d, { owner: req.owner }, "Reminder: information still needed", `GMCA is still waiting for your answer to ${req.reference}. Please respond by ${req.dueDate}.`, `/requests/${req.id}`);
  return req;
}

export function respondToRequest(d: Db, actor: Actor, requestId: string, message: string, docIds: string[]) {
  const req = d.infoRequests.find((r) => r.id === requestId);
  if (!req) throw new ServiceError("Request not found.", "NOT_FOUND");
  requireOwner(actor, req.owner);
  if (req.status !== "OPEN") throw new ServiceError("This request has already been answered.", "CONFLICT");
  if (!message.trim() && !docIds.length) throw new ServiceError("Add a message or upload at least one document.");
  for (const id of docIds) if (!d.documents.some((x) => x.id === id)) throw new ServiceError("One of the uploaded documents is missing. Upload it again.");
  req.response = { by: actor.id, at: nowIso(), message: message.trim(), docIds };
  req.status = "RESPONDED";
  const a = getAssessment(d, req.assessmentId);
  syncRequestStatus(d, a);
  audit(d, actor, "INFO_RESPONDED", "InformationRequest", req.id, `Response to ${req.reference} sent with ${docIds.length} document(s)`);
  if (a.assignedTo) notify(d, { userId: a.assignedTo }, "Response received", `${caseLabel(d, a).name} answered ${req.reference}.`, `/gmca/cases/${a.id}`);
  return req;
}

/** Closes a request: the response was reviewed, or the officer withdraws an unanswered one. Checking continues. */
export function closeRequest(d: Db, actor: Actor, requestId: string) {
  const req = d.infoRequests.find((r) => r.id === requestId);
  if (!req) throw new ServiceError("Request not found.", "NOT_FOUND");
  const a = getAssessment(d, req.assessmentId);
  requireAct(actor, a);
  const withdrawn = req.status === "OPEN";
  req.status = "CLOSED";
  syncRequestStatus(d, a);
  audit(d, actor, withdrawn ? "INFO_REQUEST_WITHDRAWN" : "INFO_REQUEST_CLOSED", "InformationRequest", req.id, `${req.reference} ${withdrawn ? "withdrawn" : "reviewed and closed"}`);
  if (withdrawn) notify(d, { owner: req.owner }, "Request withdrawn", `GMCA no longer needs an answer to ${req.reference}.`, `/requests/${req.id}`);
}

// ---------- Stage 2: making the assessment (s.72(2)) ----------

export function addAdjustment(d: Db, actor: Actor, id: string, kind: AdjustmentKind, label: string, amountMinor: number, reason: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status !== "CHECKED") throw new ServiceError("Finish checking the return before making adjustments.");
  if (!label.trim() || !reason.trim()) throw new ServiceError("An adjustment needs a description and a reason.");
  if (!Number.isInteger(amountMinor) || amountMinor === 0) throw new ServiceError("Enter a non-zero amount.");
  const adjustment = { id: nextId(d, "ADJ"), kind, label: label.trim(), amountMinor, reason: reason.trim(), by: actor.id, at: nowIso() };
  a.adjustments.push(adjustment);
  audit(d, actor, "ASSESSMENT_ADJUSTMENT", "Assessment", a.id, `${kind === "INCOME" ? "Chargeable income" : "TDS credit"} adjusted by ${amountMinor / 100} ("${label.trim()}"): ${reason.trim()}`);
  return adjustment;
}

export function removeAdjustment(d: Db, actor: Actor, id: string, adjustmentId: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status !== "CHECKED") throw new ServiceError("Adjustments can be changed only while you make the assessment.");
  const x = a.adjustments.find((j) => j.id === adjustmentId);
  if (!x) return;
  a.adjustments = a.adjustments.filter((j) => j.id !== adjustmentId);
  audit(d, actor, "ASSESSMENT_ADJUSTMENT_REMOVED", "Assessment", a.id, `Adjustment "${x.label}" removed`);
}

export type AssessmentFigures = {
  declared: { chargeableMinor: number; taxMinor: number; creditsMinor: number };
  chargeableMinor: number;
  taxMinor: number;
  creditsMinor: number;
  prepaidMinor: number;
  balanceMinor: number;
  adjusted: boolean;
};

/** The assessment as it stands: the return's own figures, the officer's adjustments, and the result. */
export function assessmentFigures(d: Db, a: Assessment): AssessmentFigures {
  const ret = returnFor(d, a);
  const calc = ret?.calculation;
  if (!ret || !calc) throw new ServiceError("The return has no calculation snapshot.");
  const rules = d.ruleSets.find((r) => r.id === calc.ruleSetId) ?? ruleSetForYear(d.ruleSets, a.year);
  const declaredChargeable = a.returnKind === "INDIVIDUAL" ? calc.figures?.chargeableMinor ?? 0 : calc.lines.find((l) => l.key === "chargeable")?.amountMinor ?? 0;
  const incomeAdj = a.adjustments.filter((x) => x.kind === "INCOME").reduce((s, x) => s + x.amountMinor, 0);
  const creditAdj = a.adjustments.filter((x) => x.kind === "CREDIT").reduce((s, x) => s + x.amountMinor, 0);
  const chargeable = Math.max(0, declaredChargeable + incomeAdj);
  let tax = calc.taxMinor;
  if (incomeAdj !== 0) {
    if (a.returnKind === "INDIVIDUAL") {
      const cls = calc.figures?.taxpayerClass;
      tax = individualTax(chargeable, rules, { rateBasis: cls?.flatRatePct == null ? "INDIVIDUAL_BANDS" : "FLAT", flatRatePct: cls?.flatRatePct ?? null });
    } else {
      const company = d.companies.find((c) => c.id === a.owner.id);
      if (!company) throw new ServiceError("Company not found.", "NOT_FOUND");
      tax = corporateTax(chargeable, rules, classForCompany(rules, company.type, a.year), activeIncentive(d.incentives, company.id, a.year));
    }
  }
  const credits = Math.max(0, calc.creditsMinor + creditAdj);
  // Anything already paid with the return counts against the assessed tax.
  const prepaid = d.liabilities.filter((l) => l.source === "INDIVIDUAL_SELF_ASSESSMENT" && l.sourceId === a.returnId).reduce((s, l) => s + l.paidMinor, 0);
  return {
    declared: { chargeableMinor: declaredChargeable, taxMinor: calc.taxMinor, creditsMinor: calc.creditsMinor },
    chargeableMinor: chargeable,
    taxMinor: tax,
    creditsMinor: credits,
    prepaidMinor: prepaid,
    balanceMinor: tax - credits - prepaid,
    adjusted: a.adjustments.length > 0
  };
}

function addMonths(isoDate: string, months: number) {
  const [y, m, day] = isoDate.slice(0, 10).split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

/** Payment within one month of the notice (s.85); objection within 30 days, or 2 months for a company (s.76(3)). */
export function noticeDates(a: Pick<Assessment, "returnKind">, issuedOn: string) {
  return { paymentDueDate: addMonths(issuedOn, 1), objectionDueDate: a.returnKind === "CORPORATE" ? addMonths(issuedOn, 2) : addDays(issuedOn, 30) };
}

export function completeAssessment(d: Db, actor: Actor, id: string, basis: "AS_FILED" | "ADJUSTED", summary: string) {
  const a = getAssessment(d, id);
  requireAct(actor, a);
  if (a.status !== "CHECKED") throw new ServiceError("Finish checking the return before making the assessment.");
  if (basis === "AS_FILED" && a.adjustments.length) throw new ServiceError("This assessment has adjustments. Remove them to accept the return as filed.");
  if (basis === "ADJUSTED" && !a.adjustments.length) throw new ServiceError("Add at least one adjustment, or accept the return as filed.");
  if (!summary.trim()) throw new ServiceError("Write the reason shown on the notice.");
  const f = assessmentFigures(d, a);
  const ret = returnFor(d, a)!;
  const now = nowIso();
  const dates = noticeDates(a, now);
  a.outcome = { basis, chargeableMinor: f.chargeableMinor, assessedTaxMinor: f.taxMinor, creditsMinor: f.creditsMinor, prepaidMinor: f.prepaidMinor, balanceMinor: f.balanceMinor, summary: summary.trim(), ...dates, by: actor.id, at: now };
  a.status = "COMPLETED";
  for (const r of d.infoRequests) if (r.assessmentId === a.id && r.status !== "CLOSED") r.status = "CLOSED";
  const label = a.returnKind === "INDIVIDUAL" ? "Individual Income Tax" : "Corporate Income Tax";
  a.noaDocId = generateDocument(d, actor.id, "NOTICE_OF_ASSESSMENT", `Notice of Assessment · ${label} ${a.year}`, a.owner, { kind: "ASSESSMENT", id: a.id }).id;
  if (f.balanceMinor > 0) {
    const liability: Liability = {
      id: nextId(d, "LIA"),
      reference: nextReference(d, "LIA", a.year),
      owner: a.owner,
      source: a.returnKind === "INDIVIDUAL" ? "INDIVIDUAL_ASSESSMENT" : "CORPORATE_ASSESSMENT",
      sourceId: a.id,
      description: `${label} ${a.year} · assessed balance`,
      amountMinor: f.balanceMinor,
      currency: ret.calculation!.reportingCurrency,
      paidMinor: 0,
      dueDate: dates.paymentDueDate,
      createdAt: now
    };
    d.liabilities.push(liability);
    a.liabilityId = liability.id;
  }
  const { reference } = caseLabel(d, a);
  audit(d, actor, "ASSESSMENT_COMPLETED", "Assessment", a.id, `${reference} assessed ${basis === "AS_FILED" ? "as filed" : "with adjustments"}: tax ${f.taxMinor / 100}, balance ${f.balanceMinor / 100}`);
  notify(d, { owner: a.owner }, "Notice of Assessment issued", `GMCA has completed the assessment of ${reference}.${f.balanceMinor > 0 ? ` A balance is payable by ${dates.paymentDueDate}.` : ""}`, a.owner.kind === "INDIVIDUAL" ? `/returns/${a.returnId}` : `/company/corporate/return/${a.returnId}`);
  return a.outcome;
}
