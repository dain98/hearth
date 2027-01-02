import { useEffect, useRef, useState, type ReactNode } from "react";
import type { HistoryEvent, HistoryPage, RecordedExpense } from "../shared/history.ts";
import { ApiError, useHouse, useTask } from "./api.ts";
import { money } from "./format.ts";
import { Dialog, ErrorNote, Field, Icon } from "./ui.tsx";

function action(event: HistoryEvent) {
  const verb = event.undoOf ? (event.before ? "undid an edit to" : "restored")
    : !event.before ? "added" : !event.after ? "deleted" : "edited";
  const e = (event.after ?? event.before)!;
  const what = e.isPayment ? `a payment from ${e.payerName} to ${e.shares[0]!.name}` : e.description;
  return `${event.actorName ?? "Hearth"} ${verb} ${what}`;
}

export function History() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="text" onClick={() => setOpen(true)}>History</button>
      {open && <HistoryList onClose={() => setOpen(false)} />}
    </>
  );
}

function HistoryList({ onClose }: { onClose: () => void }) {
  const { house } = useHouse();
  const [selected, setSelected] = useState<HistoryEvent | null>(null);
  const [generation, setGeneration] = useState(0);
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: house.timezone });
  return (
    <>
      <Dialog title="Spending history" onClose={onClose}>
        <HistoryRows key={generation} time={time} onSelect={setSelected} />
      </Dialog>
      {selected && (
        <Change key={selected.id} event={selected} time={time} onClose={() => setSelected(null)} onDone={onClose}
          refresh={() => setGeneration((n) => n + 1)} />
      )}
    </>
  );
}

// A refresh discards both the old cursor and any in-flight page, never the open draft.
function HistoryRows({ time, onSelect }: { time: Intl.DateTimeFormat; onSelect: (event: HistoryEvent) => void }) {
  const { request } = useHouse();
  const { busy, error, run } = useTask();
  const [page, setPage] = useState<HistoryPage | null>(null);
  const started = useRef(false);
  const load = () => run(async () => {
    const cursor = page ? `?beforeId=${page.events.at(-1)!.id}` : "";
    const next = await request<HistoryPage>("GET", `/history${cursor}`);
    setPage(page ? { events: page.events.concat(next.events), more: next.more } : next);
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load();
  });
  return (
    <>
      {page && (page.events.length ? (
        <ol className="rows">
          {page.events.map((event) => (
            <li key={event.id}>
              <button className="row" onClick={() => onSelect(event)}>
                <span>
                  {action(event)}
                  <small><time dateTime={event.at}>{time.format(new Date(event.at))}</time></small>
                </span>
                <b>{money((event.after ?? event.before)!.amount, event.currency)}</b>
                <Icon name="next" />
              </button>
            </li>
          ))}
        </ol>
      ) : <p>New expenses, payments and changes to them will appear here.</p>)}
      {busy && <p role="status">Loading history…</p>}
      <ErrorNote>{error}</ErrorNote>
      {!busy && (error || page?.more) && <button className="text" onClick={load}>{error ? "Try again" : "Show older changes"}</button>}
    </>
  );
}

function Change({ event, time, onClose, onDone, refresh }: {
  event: HistoryEvent; time: Intl.DateTimeFormat; onClose: () => void; onDone: () => void; refresh: () => void;
}) {
  const { act, house } = useHouse();
  const { busy, error, run, clearError } = useTask();
  const { before, after, currency } = event;
  const dismissed = useRef(false);
  const mutate = (write: () => Promise<void>, undo = false) => run(async () => {
    try {
      await write();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) refresh();
      throw e;
    }
    // A delayed response may belong to a dialog that was closed and reopened, even on the same event.
    if (undo && !dismissed.current) return onDone();
    refresh();
    if (!dismissed.current) onClose();
  });
  return (
    <Dialog title={action(event)} onClose={() => { dismissed.current = true; onClose(); }}>
      <small><time dateTime={event.at}>{time.format(new Date(event.at))}</time> ({house.timezone})</small>
      {before && <Details label="Before" expense={before} currency={currency} />}
      {after && (
        <Details label="After" expense={after} currency={currency}>
          {event.live && <NoteEditor note={after.note} busy={busy} clearError={clearError}
            save={(note) => mutate(() => act("PUT", `/expenses/${after.id}/note`, { note }, { revision: after.revision }))} />}
        </Details>
      )}
      <ErrorNote>{error}</ErrorNote>
      {event.canUndo ? (
        <div className="confirm">
          <p>Put it back as it was? Everyone's balance changes to match.{before?.isPayment && " This won't send any money."}</p>
          {currency !== house.currency && <p>The house now uses {house.currency}. The amount will stay the same, without conversion.</p>}
          <button disabled={busy} onClick={() => mutate(() => act("POST", `/history/${event.id}/undo`), true)}>
            {after ? "Undo edit" : "Undo deletion"}
          </button>
        </div>
      ) : before && !event.undoOf && <small>This change can no longer be undone.</small>}
    </Dialog>
  );
}

function Details({ label, expense: e, currency, children }: {
  label: string; expense: RecordedExpense; currency: string; children?: ReactNode;
}) {
  return (
    <section className="rows">
      <h3>{label}</h3>
      <p className="note-body"><b>{e.description}</b> · <time dateTime={e.date}>{e.date}</time></p>
      <p className="note-body">{e.payerName} paid {e.isPayment && `${e.shares[0]!.name} `}{money(e.amount, currency)}.</p>
      {children || (e.note && <p className="note-body">{e.note}</p>)}
      {!e.isPayment && (
        <ul aria-label={`Shares ${label.toLowerCase()}`}>
          {e.shares.map((s) => <li className="row" key={s.memberId}><span>{s.name}</span><b>{money(s.amount, currency)}</b></li>)}
        </ul>
      )}
      {e.receiptId !== null && (
        <a href={`/api/history/${e.receiptId}/receipt`} target="_blank" rel="noreferrer">Open receipt ({label.toLowerCase()})</a>
      )}
    </section>
  );
}

function NoteEditor({ note, save, busy, clearError }: {
  note: string; save: (text: string) => void; busy: boolean; clearError: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note);
  const [removing, setRemoving] = useState(false);
  if (removing) {
    return (
      <div className="confirm">
        <p>Delete this note for everyone?</p>
        <div className="actions">
          <button type="button" className="danger" disabled={busy} onClick={() => save("")}>Delete note</button>
          <button type="button" className="quiet" disabled={busy} onClick={() => { clearError(); setRemoving(false); }}>Keep it</button>
        </div>
      </div>
    );
  }
  if (editing) {
    return (
      <form onSubmit={(e) => { e.preventDefault(); save(text); }}>
        <Field label="Note"><textarea rows={2} maxLength={500} readOnly={busy} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <div className="actions">
          <button disabled={busy}>Save note</button>
          <button type="button" className="quiet" disabled={busy} onClick={() => { clearError(); setEditing(false); }}>Cancel</button>
        </div>
      </form>
    );
  }
  return (
    <>
      {note && <p className="note-body">{note}</p>}
      <div className="actions">
        <button type="button" className="text" disabled={busy} onClick={() => { clearError(); setText(note); setEditing(true); }}>{note ? "Edit note" : "Add note"}</button>
        {note && <button type="button" className="text" disabled={busy} onClick={() => { clearError(); setRemoving(true); }}>Delete note</button>}
      </div>
    </>
  );
}
