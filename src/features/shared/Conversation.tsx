import { Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useActor, useRun } from "../../app/core";
import type { Conversation, Db } from "../../domain/types";
import { formatDateTime } from "../../lib/format";
import { cn } from "../../lib/utils";
import { markConversationRead, sendMessage } from "../../services/chat";
import { Button } from "../../shared/gmc/Button";
import { userName } from "./ui";

/** Who a message is from, as the reader should see it. Taxpayers see "GMCA" plus the officer's name. */
function author(db: Db, id: string, staffView: boolean) {
  const u = db.users.find((x) => x.id === id);
  if (!u) return "Unknown";
  if (u.role === "ASSESSOR") return staffView ? u.name : `${u.name}, GMCA`;
  return u.name;
}

/** A conversation and a reply box. Opening it marks it read. */
export function ConversationThread({ db, conv, staffView, compact }: { db: Db; conv: Conversation; staffView: boolean; compact?: boolean }) {
  const actor = useActor();
  const run = useRun();
  // Demo: a reply is written, ready to send.
  const [text, setText] = useState(() => (!staffView ? "Thank you. Please let me know if you need anything else from me." : conv.kind === "STAFF" ? "Thanks. Let me look into it and get back to you today." : "Thank you. I'll review this and let you know if anything else is needed."));
  const end = useRef<HTMLLIElement>(null);
  const unseen = conv.messages.some((m) => m.by !== actor.id && m.at > (conv.readAt[actor.id] ?? ""));
  useEffect(() => {
    if (unseen) run((d, a) => markConversationRead(d, a, conv.id));
  }, [conv.id, unseen, run]);
  useEffect(() => {
    // Braces matter: newer browsers return a promise from scrollIntoView, which React must not receive.
    end.current?.scrollIntoView({ block: "nearest" });
  }, [conv.messages.length]);
  const caseRef = staffView && conv.assessmentId ? conv.assessmentId : undefined;
  return (
    <div className="grid gap-3">
      {!compact ? (
        <div className="grid gap-0.5">
          <p className="font-medium">{conv.subject}</p>
          <p className="text-xs text-muted">
            {conv.kind === "STAFF" ? `Between ${conv.staffIds.map((id) => userName(db, id)).join(", ")} · not visible to taxpayers` : staffView ? `With the taxpayer · visible to them` : "With GMCA"}
            {caseRef ? (
              <>
                {" · "}
                <Link to={`/gmca/cases/${caseRef}`} className="text-brand-ink underline-offset-4 hover:underline">Open the case</Link>
              </>
            ) : null}
          </p>
        </div>
      ) : null}
      <ol className={cn("grid gap-2 overflow-y-auto", compact ? "max-h-72" : "max-h-[28rem]")} aria-label="Messages">
        {conv.messages.map((m) => {
          const mine = m.by === actor.id;
          return (
            <li key={m.id} className={cn("grid max-w-[85%] gap-1 border px-3 py-2 text-sm", mine ? "justify-self-end border-brand-200 bg-brand-50" : "justify-self-start border-line bg-surface")}>
              <span className="text-xs text-muted">
                {mine ? "You" : author(db, m.by, staffView)} · {formatDateTime(m.at)}
              </span>
              <span className="whitespace-pre-line text-fg">{m.text}</span>
            </li>
          );
        })}
        <li ref={end} aria-hidden="true" />
      </ol>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (run((d, a) => sendMessage(d, a, conv.id, text)) !== undefined) setText("");
        }}
      >
        <label className="grid flex-1 gap-1 text-sm">
          <span className="sr-only">Reply</span>
          <textarea className="control h-auto min-h-[2.5rem] py-2" rows={2} placeholder="Write a reply" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Button type="submit" size="md" aria-label="Send">
          <Send /> Send
        </Button>
      </form>
    </div>
  );
}
