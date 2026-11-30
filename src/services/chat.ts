import { audit, nextId, notify, ServiceError, type Actor } from "../domain/store";
import { hasPermission, ownsOwner } from "../domain/permissions";
import type { Conversation, Db, ID, OwnerRef } from "../domain/types";
import { nowIso } from "./clock";

/**
 * Messages. Tax officers talk to each other (STAFF) and to taxpayers (TAXPAYER). A taxpayer sees
 * only TAXPAYER conversations about their own record, and can reply in them. Messages are records:
 * they are kept with the case and never edited.
 */

const MAX_LENGTH = 4_000;

function isOfficer(actor: Actor) {
  return hasPermission(actor, "assessment.act");
}

export function canSee(actor: Actor, c: Conversation) {
  if (isOfficer(actor)) return c.kind === "TAXPAYER" || c.staffIds.includes(actor.id);
  return c.kind === "TAXPAYER" && !!c.owner && ownsOwner(actor, c.owner);
}

export function conversationsFor(d: Db, actor: Actor) {
  const last = (c: Conversation) => c.messages[c.messages.length - 1]?.at ?? c.createdAt;
  return d.conversations
    .filter((c) => canSee(actor, c))
    // Officers see the taxpayer conversations they wrote in, or that belong to their cases.
    .filter((c) => !isOfficer(actor) || c.kind === "STAFF" || c.staffIds.includes(actor.id) || d.assessments.some((a) => a.id === c.assessmentId && a.assignedTo === actor.id))
    .sort((a, b) => last(b).localeCompare(last(a)));
}

export function unreadIn(c: Conversation, userId: ID) {
  const seen = c.readAt[userId] ?? "";
  return c.messages.filter((m) => m.by !== userId && m.at > seen).length;
}

function link(c: Conversation, forStaff: boolean) {
  return forStaff ? `/gmca/messages?c=${c.id}` : `/messages?c=${c.id}`;
}

function clean(text: string) {
  const t = text.trim();
  if (!t) throw new ServiceError("Write a message first.");
  if (t.length > MAX_LENGTH) throw new ServiceError(`Keep a message under ${MAX_LENGTH.toLocaleString("en-US")} characters.`);
  return t;
}

export function startConversation(d: Db, actor: Actor, input: { kind: Conversation["kind"]; subject: string; text: string; staffIds?: ID[]; owner?: OwnerRef; assessmentId?: ID }): Conversation {
  if (!isOfficer(actor)) throw new ServiceError("Only GMCA tax officers start conversations.", "FORBIDDEN");
  const text = clean(input.text);
  let staffIds = [actor.id];
  if (input.kind === "STAFF") {
    const others = (input.staffIds ?? []).filter((id) => id !== actor.id);
    if (!others.length) throw new ServiceError("Choose a colleague to write to.");
    for (const id of others) {
      const u = d.users.find((x) => x.id === id);
      if (!u || u.role !== "ASSESSOR" || u.status !== "ACTIVE") throw new ServiceError("You can write to active GMCA tax officers only.");
    }
    staffIds = [actor.id, ...others];
  } else {
    const o = input.owner;
    if (!o || !(o.kind === "INDIVIDUAL" ? d.taxpayers.some((t) => t.id === o.id) : d.companies.some((c) => c.id === o.id))) throw new ServiceError("Choose the taxpayer to write to.");
  }
  if (input.assessmentId && !d.assessments.some((a) => a.id === input.assessmentId)) throw new ServiceError("Case not found.", "NOT_FOUND");
  const now = nowIso();
  const c: Conversation = {
    id: nextId(d, "CONV"),
    kind: input.kind,
    subject: input.subject.trim() || (input.kind === "STAFF" ? "Discussion" : "Message from GMCA"),
    staffIds,
    owner: input.kind === "TAXPAYER" ? input.owner : undefined,
    assessmentId: input.assessmentId,
    messages: [{ id: nextId(d, "MSG"), by: actor.id, at: now, text }],
    readAt: { [actor.id]: now },
    createdBy: actor.id,
    createdAt: now
  };
  d.conversations.push(c);
  deliver(d, actor, c, text);
  audit(d, actor, "CONVERSATION_STARTED", "Conversation", c.id, `${c.kind === "STAFF" ? "Officer" : "Taxpayer"} conversation started: ${c.subject}`);
  return c;
}

export function sendMessage(d: Db, actor: Actor, conversationId: ID, text: string) {
  const c = d.conversations.find((x) => x.id === conversationId);
  if (!c || !canSee(actor, c)) throw new ServiceError("Conversation not found.", "NOT_FOUND");
  const body = clean(text);
  if (isOfficer(actor) && !c.staffIds.includes(actor.id)) c.staffIds.push(actor.id);
  const now = nowIso();
  const message = { id: nextId(d, "MSG"), by: actor.id, at: now, text: body };
  c.messages.push(message);
  c.readAt[actor.id] = now;
  deliver(d, actor, c, body);
  return message;
}

function deliver(d: Db, actor: Actor, c: Conversation, text: string) {
  const preview = text.length > 120 ? `${text.slice(0, 117)}…` : text;
  const officer = isOfficer(actor);
  for (const id of c.staffIds) if (id !== actor.id) notify(d, { userId: id }, `Message from ${actor.name}`, preview, link(c, true));
  if (c.kind === "TAXPAYER" && c.owner && officer) notify(d, { owner: c.owner }, "New message from GMCA", preview, link(c, false));
}

export function markConversationRead(d: Db, actor: Actor, conversationId: ID) {
  const c = d.conversations.find((x) => x.id === conversationId);
  if (!c || !canSee(actor, c)) return;
  c.readAt[actor.id] = nowIso();
}
