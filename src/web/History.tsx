import { useEffect, useRef, useState } from "react";
import type { HistoryEvent, HistoryPage, RecordedExpense } from "../shared/history.ts";
import { useHouse, useTask } from "./api.ts";
import { money } from "./format.ts";
import { Dialog, ErrorNote, Icon } from "./ui.tsx";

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
  const { request, house } = useHouse();
  const { busy, error, run } = useTask();
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [selected, setSelected] = useState<HistoryEvent | null>(null);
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
  const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium", timeZone: house.timezone });
  return (
    <>
      <Dialog title="Spending history" onClose={onClose}>
        {page && (page.events.length ? (
          <ol className="rows">
            {page.events.map((event) => (
              <li key={event.id}>
                <button className="row" onClick={() => setSelected(event)}>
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
      </Dialog>
      {selected && <Change event={selected} time={time} onClose={() => setSelected(null)} onDone={onClose} />}
    </>
  );
}

function Change({ event, time, onClose, onDone }: {
  event: HistoryEvent; time: Intl.DateTimeFormat; onClose: () => void; onDone: () => void;
}) {
  const { act, house } = useHouse();
  const { busy, error, run } = useTask();
  const { before, after, currency } = event;
  return (
    <Dialog title={action(event)} onClose={onClose}>
      <small><time dateTime={event.at}>{time.format(new Date(event.at))}</time> ({house.timezone})</small>
      {before && <Details label="Before" expense={before} currency={currency} />}
      {after && <Details label="After" expense={after} currency={currency} />}
      {event.canUndo ? (
        <div className="confirm">
          <p>Put it back as it was? Everyone's balance changes to match.{before?.isPayment && " This won't send any money."}</p>
          {currency !== house.currency && <p>The house now uses {house.currency}. The amount will stay the same, without conversion.</p>}
          <button disabled={busy} onClick={() => run(async () => { await act("POST", `/history/${event.id}/undo`); onDone(); })}>
            {after ? "Undo edit" : "Undo deletion"}
          </button>
          <ErrorNote>{error}</ErrorNote>
        </div>
      ) : before && !event.undoOf && <small>This change can no longer be undone.</small>}
    </Dialog>
  );
}

function Details({ label, expense: e, currency }: { label: string; expense: RecordedExpense; currency: string }) {
  return (
    <section className="rows">
      <h3>{label}</h3>
      <p className="note-body"><b>{e.description}</b> · <time dateTime={e.date}>{e.date}</time></p>
      <p className="note-body">{e.payerName} paid {e.isPayment && `${e.shares[0]!.name} `}{money(e.amount, currency)}.</p>
      {e.note && <p className="note-body">{e.note}</p>}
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
