import type { AuditEntry } from "@/lib/guardrails/flags";
import { undoChangeAction } from "../actions";

/**
 * "Recent changes": who changed what, when, and why, newest first. An Undo button appears only on
 * entries that planUndo() says can be reversed right now AND only when the viewer's role allows it
 * (`undoable` holds the ids). The server re-checks both when the button is pressed.
 */
export function AuditList({
  entries,
  undoable,
  returnTo,
}: {
  entries: AuditEntry[];
  undoable: ReadonlySet<string>;
  returnTo: "/admin/runs" | "/admin/experiments";
}) {
  if (entries.length === 0) return null;

  return (
    <div>
      <h3 className="text-xs font-bold uppercase tracking-wide text-violet-700 mb-1">Recent changes</h3>
      <ul className="space-y-1 text-xs text-violet-900">
        {entries.map((a) => (
          <li key={a.id ?? `${a.at}-${a.action}-${a.detail}`} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono">
              {a.at.replace("T", " ").slice(0, 19)}Z · {a.actor ? <strong>{a.actor}</strong> : <em>unknown</em>} ·{" "}
              {a.detail ?? a.action.replaceAll("_", " ")}
              {a.note ? ` — ${a.note}` : ""}
            </span>
            {a.id && undoable.has(a.id) && (
              <form action={undoChangeAction}>
                <input type="hidden" name="id" value={a.id} />
                <input type="hidden" name="returnTo" value={returnTo} />
                <button
                  type="submit"
                  className="rounded-lg border border-violet-300 bg-white px-2 py-0.5 text-xs font-semibold text-violet-800 hover:bg-violet-50"
                >
                  Undo
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
