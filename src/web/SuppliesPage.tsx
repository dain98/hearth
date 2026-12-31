import { useState } from "react";
import type { Supply } from "../shared/types.ts";
import { useHouse, useOperationKey, useTask } from "./api.ts";
import { active, list } from "./format.ts";
import { AddButton, Dialog, ErrorNote, Field, MoneyField, readMoney, Remove } from "./ui.tsx";

const status = (s: Supply) => (s.out ? "Run out" : s.daysLeft === 0 ? "Probably run out" : s.daysLeft === 1 ? "About a day left" : `About ${s.daysLeft} days left`);

export function SuppliesPage() {
  const { house, act } = useHouse();
  const [editing, setEditing] = useState<Supply | "new" | null>(null);
  const [buying, setBuying] = useState<Supply | null>(null);
  const { busy, error, run } = useTask();
  const needed = house.supplies.filter((s) => s.needed);
  return (
    <>
      <div className="page-head">
        <h1>{!house.supplies.length ? "What do you keep running out of?" : needed.length ? `Buy ${list(needed.map((s) => s.name.toLowerCase()))}` : "Nothing to buy right now"}</h1>
        {!house.supplies.length && <p>Add things the house shares, like toilet roll. Hearth estimates when each will run out.</p>}
        <div className="actions">{house.supplies.length ? <AddButton label="Add item" onClick={() => setEditing("new")} /> : <button onClick={() => setEditing("new")}>Add item</button>}</div>
        <ErrorNote>{error}</ErrorNote>
      </div>
      <ul className="supplies">
        {house.supplies.toSorted((a, b) => Number(b.needed) - Number(a.needed)).map((s) => (
          <li key={s.id}>
            <button className="name" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>{s.name}</button>
            <div className="bolt"><i style={{ width: `${(100 * s.daysLeft) / s.lastsDays}%` }} /></div>
            <span className="status">{status(s)}</span>
            <div className="actions">
              {!s.out && <button className="quiet" disabled={busy} onClick={() => run(() => act("POST", `/supplies/${s.id}/out`, undefined, { revision: s.revision }))}>It's run out</button>}
              <button className={s.needed ? "" : "quiet"} onClick={() => setBuying(s)}>Bought it</button>
            </div>
          </li>
        ))}
      </ul>
      {editing && <SupplyDialog supply={editing === "new" ? null : editing} onBought={() => { setBuying(editing as Supply); setEditing(null); }} onClose={() => setEditing(null)} />}
      {buying && <BoughtDialog supply={buying} onClose={() => setBuying(null)} />}
    </>
  );
}

function BoughtDialog({ supply, onClose }: { supply: Supply; onClose: () => void }) {
  const { house, act } = useHouse();
  const [amount, setAmount] = useState("");
  const { busy, error, onSubmit } = useTask();
  const key = useOperationKey();
  const [members] = useState(() => active(house).map((m) => m.id));
  const count = members.length;
  return (
    <Dialog title={`Bought ${supply.name.toLowerCase()}`} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        await act("POST", `/supplies/${supply.id}/bought`, { amount: amount.trim() ? readMoney(amount, house.currency) : null, members }, { revision: supply.revision, key: key() });
        onClose();
      })}>
        <MoneyField label="What did you pay?" required={false} value={amount} onChange={setAmount}
          hint={count > 1 ? `Split equally between all ${count} of you. Leave it empty to only restock.` : "Leave it empty to only restock."} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>Restock</button>
      </form>
    </Dialog>
  );
}

function SupplyDialog({ supply, onBought, onClose }: { supply: Supply | null; onBought: () => void; onClose: () => void }) {
  const { act } = useHouse();
  const [name, setName] = useState(supply?.name ?? "");
  const [days, setDays] = useState(String(supply?.lastsDays ?? 30));
  const { busy, error, run, onSubmit } = useTask();
  return (
    <Dialog title={supply ? supply.name : "Add item"} onClose={onClose}>
      {supply && (
        <div className="actions">
          <button disabled={busy} onClick={onBought}>Bought it</button>
          {!supply.out && <button className="quiet" disabled={busy} onClick={() => run(async () => { await act("POST", `/supplies/${supply.id}/out`, undefined, { revision: supply.revision }); onClose(); })}>It's run out</button>}
        </div>
      )}
      <form onSubmit={onSubmit(async () => {
        await act(supply ? "PUT" : "POST", supply ? `/supplies/${supply.id}` : "/supplies", { name, lastsDays: Number(days) }, { revision: supply?.revision });
        onClose();
      })}>
        <Field label="Item"><input required maxLength={40} placeholder="Dishwasher tablets" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="How many days does it usually last?" hint={`${supply ? "" : "Counting starts today. "}A guess is fine: it adjusts each time you say it's run out.`}>
          <input type="number" min={1} max={730} required value={days} onChange={(e) => setDays(e.target.value)} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <button className={supply ? "quiet" : undefined} disabled={busy}>{supply ? "Save item" : "Add item"}</button>
      </form>
      {supply && <Remove label="Delete item" confirm={`Stop tracking ${supply.name}?`} path={`/supplies/${supply.id}`} revision={supply.revision} onDone={onClose} />}
    </Dialog>
  );
}
