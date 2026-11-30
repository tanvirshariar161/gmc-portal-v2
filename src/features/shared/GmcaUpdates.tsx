import { navigate, useActor, useDb } from "../../app/core";
import type { OwnerRef } from "../../domain/types";
import { formatDate } from "../../lib/format";
import { conversationsFor, unreadIn } from "../../services/chat";
import { Button } from "../../shared/gmc/Button";
import { Alert } from "../../shared/gmc/Layout";
import { openRequestsFor } from "./queries";

/** On a taxpayer's overview: open GMCA requests (with any reminders) and unread messages from their officer. */
export function GmcaUpdates({ owner }: { owner: OwnerRef }) {
  const db = useDb();
  const actor = useActor();
  const requests = openRequestsFor(db, owner).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const unread = conversationsFor(db, actor).filter((c) => unreadIn(c, actor.id) > 0);
  return (
    <>
      {requests.map((r) => {
        const last = r.reminders[r.reminders.length - 1];
        return (
          <Alert key={r.id} tone={last ? "rejected" : "action"} title={last ? "Reminder: GMCA is still waiting for your information" : "GMCA needs more information"} action={<Button size="sm" onClick={() => navigate(`/requests/${r.id}`)}>Respond</Button>}>
            {r.message.slice(0, 160)}
            {r.message.length > 160 ? "…" : ""} Respond by <strong>{formatDate(r.dueDate)}</strong>.
            {last ? ` Reminder sent on ${formatDate(last.at)}.` : ""}
          </Alert>
        );
      })}
      {unread.map((c) => (
        <Alert key={c.id} tone="review" title="New message from your tax officer" action={<Button size="sm" variant="secondary" onClick={() => navigate(`/messages?c=${c.id}`)}>Read and reply</Button>}>
          {c.subject}: {c.messages[c.messages.length - 1]!.text.slice(0, 140)}
          {c.messages[c.messages.length - 1]!.text.length > 140 ? "…" : ""}
        </Alert>
      ))}
    </>
  );
}
