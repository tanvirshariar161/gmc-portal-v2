import { nextId, ServiceError, type Actor } from "../domain/store";
import { require } from "../domain/permissions";
import type { Assessment, Db, ID, InformationRequest, OwnerRef } from "../domain/types";
import { caseLabel, returnFor } from "./assessment";
import { officerForOwner } from "./assignments";
import { checkingProgress } from "./checklist";
import { nowIso, today } from "./clock";

/**
 * A tax officer's work, worked out from the cases themselves so nothing has to be kept up to date
 * by hand, plus the to-dos and private notes the officer keeps for themselves.
 */

export type Stage = "NEW" | "TO_CHECK" | "WAITING" | "RESPONSE" | "READY" | "ASSESSED";

export const STAGE_LABEL: Record<Stage, string> = {
  NEW: "Not picked up",
  TO_CHECK: "Checking",
  WAITING: "Waiting on taxpayer",
  RESPONSE: "Response to review",
  READY: "Ready to assess",
  ASSESSED: "Assessed"
};

export function stageOf(a: Assessment): Stage {
  switch (a.status) {
    case "NOT_ASSIGNED":
      return "NEW";
    case "ASSIGNED":
    case "UNDER_REVIEW":
      return "TO_CHECK";
    case "INFO_REQUIRED":
      return "WAITING";
    case "RESPONSE_RECEIVED":
      return "RESPONSE";
    case "CHECKED":
      return "READY";
    case "COMPLETED":
      return "ASSESSED";
  }
}

export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
}

/** Requests still open (waiting for the taxpayer), earliest due first. */
export function openRequestsOf(d: Db, assessmentId: ID): InformationRequest[] {
  return d.infoRequests.filter((r) => r.assessmentId === assessmentId && r.status === "OPEN").sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

export function answeredRequestsOf(d: Db, assessmentId: ID): InformationRequest[] {
  return d.infoRequests.filter((r) => r.assessmentId === assessmentId && r.status === "RESPONDED");
}

const sameOwner = (a?: OwnerRef, b?: OwnerRef) => !!a && !!b && a.kind === b.kind && a.id === b.id;

/** Does a note or to-do concern this taxpayer, directly or through one of their cases? */
export function concerns(d: Db, x: { about?: OwnerRef; assessmentId?: ID }, owner: OwnerRef) {
  return sameOwner(x.about, owner) || sameOwner(d.assessments.find((a) => a.id === x.assessmentId)?.owner, owner);
}

export type WorkItem = {
  assessmentId: ID;
  stage: Stage;
  /** What to do, as a short instruction. */
  action: string;
  name: string;
  reference: string;
  kind: Assessment["returnKind"];
  year: number;
  /** Why it is on the list, in plain words. */
  reason: string;
  submittedAt?: string;
  dueDate?: string;
  overdue: boolean;
  rank: number;
};

/** The next step on one case, from the officer's point of view. */
export function nextStep(d: Db, a: Assessment): Omit<WorkItem, "assessmentId" | "name" | "reference" | "kind" | "year" | "submittedAt"> {
  const stage = stageOf(a);
  const req = openRequestsOf(d, a.id)[0];
  const answered = answeredRequestsOf(d, a.id)[0];
  const t = today();
  switch (stage) {
    case "NEW":
      return { stage, action: "Pick up and check", reason: "New return, not picked up yet", overdue: false, rank: 5 };
    case "TO_CHECK": {
      if (a.status === "ASSIGNED") return { stage, action: "Start checking", reason: "Assigned to you, not started", overdue: false, rank: 4 };
      const p = checkingProgress(d, a);
      return { stage, action: "Continue checking", reason: `${p.done} of ${p.total} checks done${p.issues ? `, ${p.issues} issue${p.issues === 1 ? "" : "s"} noted` : ""}`, overdue: false, rank: 3 };
    }
    case "WAITING": {
      const late = !!req && req.dueDate < t;
      return late
        ? { stage, action: "Follow up", reason: `Answer to ${req!.reference} is ${daysBetween(req!.dueDate, t)} day${daysBetween(req!.dueDate, t) === 1 ? "" : "s"} overdue`, dueDate: req!.dueDate, overdue: true, rank: 1 }
        : { stage, action: "Wait for the answer", reason: req ? `${req.reference} due ${req.dueDate}` : "Waiting on the taxpayer", dueDate: req?.dueDate, overdue: false, rank: 6 };
    }
    case "RESPONSE":
      return { stage, action: "Review the response", reason: answered ? `The taxpayer answered ${answered.reference}` : "The taxpayer answered", overdue: false, rank: 1 };
    case "READY":
      return { stage, action: "Make the assessment", reason: "Checking finished", overdue: false, rank: 2 };
    case "ASSESSED":
      return { stage, action: "Assessed", reason: a.outcome ? `Notice issued ${a.outcome.at.slice(0, 10)}` : "Notice issued", overdue: false, rank: 9 };
  }
}

export function workItem(d: Db, a: Assessment): WorkItem {
  const { name, reference } = caseLabel(d, a);
  return { assessmentId: a.id, name, reference, kind: a.returnKind, year: a.year, submittedAt: returnFor(d, a)?.submittedAt, ...nextStep(d, a) };
}

const byRank = (x: WorkItem, y: WorkItem) => x.rank - y.rank || (x.dueDate ?? x.submittedAt ?? "").localeCompare(y.dueDate ?? y.submittedAt ?? "");

/**
 * The officer's day: what to do now (their own open cases, plus new returns nobody has picked up that
 * belong to them or to no officer), and what is waiting on taxpayers.
 */
export function officerWork(d: Db, officerId: ID) {
  const items = d.assessments
    .filter((a) => a.status !== "COMPLETED" && (a.assignedTo === officerId || (!a.assignedTo && (officerForOwner(d, a.owner) ?? officerId) === officerId)))
    .map((a) => workItem(d, a));
  const waiting = items.filter((x) => x.stage === "WAITING" && !x.overdue).sort(byRank);
  const now = items.filter((x) => !waiting.includes(x)).sort(byRank);
  const month = today().slice(0, 7);
  const assessedThisMonth = d.assessments.filter((a) => a.status === "COMPLETED" && a.outcome?.by === officerId && a.outcome.at.startsWith(month)).length;
  return { now, waiting, assessedThisMonth };
}

// ---------- Personal to-dos ----------

function requireOfficer(actor: Actor) {
  require(actor, "assessment.act");
}

/** A case link implies its taxpayer; a taxpayer link alone is allowed too. */
function link(d: Db, input: { assessmentId?: ID; about?: OwnerRef }) {
  const a = input.assessmentId ? d.assessments.find((x) => x.id === input.assessmentId) : undefined;
  if (input.assessmentId && !a) throw new ServiceError("Case not found.", "NOT_FOUND");
  const about = a?.owner ?? input.about;
  if (about && !(about.kind === "INDIVIDUAL" ? d.taxpayers.some((t) => t.id === about.id) : d.companies.some((c) => c.id === about.id))) throw new ServiceError("Taxpayer not found.", "NOT_FOUND");
  return { assessmentId: a?.id, about };
}

export function addTask(d: Db, actor: Actor, input: { title: string; dueDate?: string; assessmentId?: ID; about?: OwnerRef }) {
  requireOfficer(actor);
  if (!input.title.trim()) throw new ServiceError("Write what you need to do.");
  const task = { id: nextId(d, "TASK"), ownerId: actor.id, title: input.title.trim(), dueDate: input.dueDate || undefined, ...link(d, input), done: false, createdAt: nowIso() };
  d.officerTasks.unshift(task);
  return task;
}

function ownTask(d: Db, actor: Actor, id: ID) {
  requireOfficer(actor);
  const t = d.officerTasks.find((x) => x.id === id);
  if (!t || t.ownerId !== actor.id) throw new ServiceError("To-do not found.", "NOT_FOUND");
  return t;
}

export function setTaskDone(d: Db, actor: Actor, id: ID, done: boolean) {
  const t = ownTask(d, actor, id);
  t.done = done;
  t.doneAt = done ? nowIso() : undefined;
}

export function removeTask(d: Db, actor: Actor, id: ID) {
  ownTask(d, actor, id);
  d.officerTasks = d.officerTasks.filter((x) => x.id !== id);
}

export function tasksOf(d: Db, officerId: ID) {
  return d.officerTasks.filter((t) => t.ownerId === officerId).sort((a, b) => Number(a.done) - Number(b.done) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || b.createdAt.localeCompare(a.createdAt));
}

// ---------- Private notes ----------

export function addPersonalNote(d: Db, actor: Actor, text: string, linkTo: { assessmentId?: ID; about?: OwnerRef } = {}) {
  requireOfficer(actor);
  if (!text.trim()) throw new ServiceError("Write a note first.");
  const note = { id: nextId(d, "PNOTE"), ownerId: actor.id, text: text.trim(), at: nowIso(), ...link(d, linkTo) };
  d.officerNotes.unshift(note);
  return note;
}

export function removePersonalNote(d: Db, actor: Actor, id: ID) {
  requireOfficer(actor);
  const n = d.officerNotes.find((x) => x.id === id);
  if (!n || n.ownerId !== actor.id) throw new ServiceError("Note not found.", "NOT_FOUND");
  d.officerNotes = d.officerNotes.filter((x) => x.id !== id);
}
