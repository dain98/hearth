import { useEffect, useRef, useState, type ReactNode } from "react";
import { ALL, apportion, shareOut, splitEqually, type Share, type Split } from "../shared/money.ts";
import type { Transfer } from "../shared/money.ts";
import { payOptions } from "../shared/pay.ts";
import { readReceiptText, type ReceiptFacts } from "../shared/receipt.ts";
import type { Bill, Expense, House } from "../shared/types.ts";
import { call, useHouse, useTask } from "./api.ts";
import { dayMonth, memberOf, money, moneyInput, monthYear, nameOf, parseMoney } from "./format.ts";
import { PercentSliders } from "./PercentSliders.tsx";
import { openImage, shrink, toJpeg } from "./photo.ts";
import { readText } from "./scan.ts";
import { AddButton, CopyField, Dialog, ErrorNote, everyone, Field, Icon, MemberChecks, MemberSelect, MoneyField, PhotoButton, readMoney, Remove } from "./ui.tsx";

const PAGE = 50;

export function MoneyPage() {
  const { house } = useHouse();
  const [expense, setExpense] = useState<Expense | "new" | null>(null);
  const [photo, setPhoto] = useState<File | undefined>();
  // Kept as it was when opened: the page refreshes underneath, and someone may already have sent this amount.
  const [settling, setSettling] = useState<Settling | null>(null);
  const settle = (t: Transfer) => setSettling({ ...t, after: house.ledger });
  const [adding, setAdding] = useState(false);
  const [listing, setListing] = useState(false);
  const [paying, setPaying] = useState(false);
  const [bill, setBill] = useState<Bill | "new" | null>(null);
  const [shown, setShown] = useState(PAGE);
  const cash = (n: number) => money(n, house.currency);
  const scan = (file: File) => { setAdding(false); setPhoto(file); setExpense("new"); };
  const nextBill = house.bills.map((b) => b.nextOn).toSorted()[0];
  const balance = house.balances.find((b) => b.memberId === house.me.id)!.amount;
  const months = Map.groupBy(house.expenses.slice(0, shown), (e) => monthYear(e.date));

  return (
    <>
      <div className="page-head">
        <h1>{balance > 0 ? `You're owed ${cash(balance)}` : balance < 0 ? `You owe ${cash(-balance)}` : house.transfers.length ? "You're settled up" : "Everyone is settled up"}</h1>
        <div className="actions wide">
          <button onClick={() => setExpense("new")}>Add expense</button>
          <PhotoButton label="Scan receipt" onPick={scan} />
          <button className="quiet" onClick={() => setBill("new")}>Add monthly bill</button>
        </div>
        <div className="narrow"><AddButton label="Add" onClick={() => setAdding(true)} /></div>
      </div>
      <div className="columns">
        <section>
          <h2>Spending</h2>
          {!house.expenses.length && <p>Nothing yet. Add the first thing someone paid for on everyone's behalf.</p>}
          {[...months].map(([month, expenses]) => (
            <div key={month}>
              <h3>{month}</h3>
              <ul className="rows">
                {expenses.map((e) => {
                  const mine = e.shares.find((s) => s.memberId === house.me.id)?.amount ?? 0;
                  return (
                    <li key={e.id}>
                      <button className="row" onClick={() => setExpense(e)}>
                        <time dateTime={e.date}>{dayMonth(e.date)}</time>
                        <span>
                          {e.isPayment ? `${nameOf(house, e.payerId)} paid ${e.shares[0]!.memberId === house.me.id ? "you" : memberOf(house, e.shares[0]!.memberId).name} back` : e.description}
                          {!e.isPayment && <small>{nameOf(house, e.payerId)} paid, {!mine ? "none of it yours" : mine === e.amount ? "all yours" : `your share ${cash(mine)}`}</small>}
                          {e.note && <small className="note">{e.note}</small>}
                        </span>
                        <b>{cash(e.amount)}</b>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {house.expenses.length > shown && <button className="text" onClick={() => setShown(shown + PAGE)}>Show older spending</button>}
        </section>
        <div>
          {house.transfers.length > 0 && (
            <section>
              <h2 className="wide">To settle up</h2>
              <ul className="rows">
                {house.transfers.toSorted((a, b) => Number(b.from === house.me.id) - Number(a.from === house.me.id)).map((t) => (
                  <li key={`${t.from}-${t.to}`}>
                    {t.from === house.me.id
                      ? <div className="row"><span>{whoPays(house, t)}<b>{cash(t.amount)}</b></span><button aria-label={`Settle up with ${memberOf(house, t.to).name}`} onClick={() => settle(t)}>Settle up</button></div>
                      : <button className="row" onClick={() => settle(t)}><span>{whoPays(house, t)}</span><b>{cash(t.amount)}</b><Icon name="next" /></button>}
                  </li>
                ))}
              </ul>
              <button className="text wide" onClick={() => setPaying(true)}>Record another payment</button>
            </section>
          )}
          <section className="wide">
            <h2>Monthly bills</h2>
            <Bills onOpen={setBill} />
          </section>
          {nextBill && (
            <button className="row narrow" onClick={() => setListing(true)}>
              <span>Monthly bills<small>Next on {dayMonth(nextBill)}</small></span><b>{cash(house.bills.reduce((t, b) => t + b.amount, 0))}</b><Icon name="next" />
            </button>
          )}
        </div>
      </div>
      {adding && (
        <Dialog title="Add" onClose={() => setAdding(false)}>
          <div className="menu">
            <button className="row" onClick={() => { setAdding(false); setExpense("new"); }}><span>Expense</span><Icon name="next" /></button>
            <PhotoButton look="row" label="Scan a receipt" onPick={scan}><Icon name="next" /></PhotoButton>
            <button className="row" onClick={() => { setAdding(false); setBill("new"); }}><span>Monthly bill</span><Icon name="next" /></button>
            {house.transfers.length > 0 && <button className="row" onClick={() => { setAdding(false); setPaying(true); }}><span>Payment between housemates</span><Icon name="next" /></button>}
          </div>
        </Dialog>
      )}
      {listing && <Dialog title="Monthly bills" onClose={() => setListing(false)}><Bills onOpen={setBill} /></Dialog>}
      {settling && <SettleDialog transfer={settling} onClose={() => setSettling(null)} />}
      {expense && (expense !== "new" && expense.isPayment
        ? <PaymentDialog payment={expense} onClose={() => setExpense(null)} />
        : <ExpenseDialog expense={expense === "new" ? null : expense} photo={photo} onClose={() => { setExpense(null); setPhoto(undefined); }} />)}
      {paying && <RecordPayment onClose={() => setPaying(false)} />}
      {bill && <BillDialog bill={bill === "new" ? null : bill} onClose={() => setBill(null)} />}
    </>
  );
}

const whoPays = (house: House, t: Transfer) => `${nameOf(house, t.from)} ${t.from === house.me.id ? "pay" : "pays"} ${t.to === house.me.id ? "you" : memberOf(house, t.to).name}`;

function Bills({ onOpen }: { onOpen: (b: Bill) => void }) {
  const { house } = useHouse();
  if (!house.bills.length) return <p>Rent, broadband, energy: add each once and Hearth splits it every month.</p>;
  return (
    <ul className="rows">
      {house.bills.map((b) => (
        <li key={b.id}>
          <button className="row" onClick={() => onOpen(b)}>
            <span>{b.description}<small>{nameOf(house, b.payerId)} {b.payerId === house.me.id ? "pay" : "pays"}, next on {dayMonth(b.nextOn)}</small>{b.note && <small className="note">{b.note}</small>}</span>
            <b>{money(b.amount, house.currency)}</b>
          </button>
        </li>
      ))}
    </ul>
  );
}

type Settling = Transfer & { after: number };

/** Ways to pay, for whoever owes it, and marking it as paid. */
function SettleDialog({ transfer: t, onClose }: { transfer: Settling; onClose: () => void }) {
  const { house, act } = useHouse();
  const { busy, error, run } = useTask();
  const [zelle, setZelle] = useState(false);
  const payee = memberOf(house, t.to);
  const mine = t.from === house.me.id;
  const current = house.transfers.some((x) => x.from === t.from && x.to === t.to && x.amount === t.amount);
  const options = mine && current ? payOptions(payee, t.amount, house.currency, "Settling up on Hearth") : [];
  return (
    <Dialog title={`${whoPays(house, t)} ${money(t.amount, house.currency)}`} onClose={onClose}>
      {options.length > 0 && (
        <div className="actions">
          {options.map((o) => o.url
            ? <a key={o.service} className="button" aria-label={`Pay ${payee.name} with ${o.service}`} href={o.url} target="_blank" rel="noopener noreferrer">{o.service}</a>
            : <button key={o.service} aria-label={`Pay ${payee.name} with ${o.service}`} aria-expanded={zelle} onClick={() => setZelle(!zelle)}>{o.service}</button>)}
        </div>
      )}
      {!current && <p role="status">This has changed since you opened it. Only mark it as paid if {money(t.amount, house.currency)} was already sent.</p>}
      {zelle && current && payee.zelle && (
        <>
          <p>Zelle only works inside your bank's app, so it can't be opened from here. Send this amount to this person there:</p>
          <CopyField label="Amount" value={moneyInput(t.amount, "USD")} />
          <CopyField label="Zelle email or phone" value={payee.zelle} />
        </>
      )}
      {mine && current && !(payee.paypal || payee.venmo || payee.zelle) && <small>{payee.name} hasn't added PayPal, Venmo or Zelle yet.</small>}
      <button className="quiet" disabled={busy} onClick={() => run(async () => { await act("POST", "/payments", t); onClose(); })}>Mark as paid</button>
      <ErrorNote>{error}</ErrorNote>
    </Dialog>
  );
}

/** For part payments, and for money already sent when the suggested payments have since changed. */
function RecordPayment({ onClose }: { onClose: () => void }) {
  const { house, act } = useHouse();
  // What was on screen when this opened. The page refreshes underneath, which must not hide a duplicate.
  const [after] = useState(house.ledger);
  const owing = house.balances.filter((b) => b.amount).map((b) => b.memberId);
  // Both people come from the same suggestion, so that the money goes the right way.
  const [suggested] = useState(() => {
    const mine = house.transfers.find((t) => t.from === house.me.id) ?? house.transfers.find((t) => t.to === house.me.id) ?? house.transfers[0];
    return mine ?? { from: house.me.id, to: house.members.find((m) => m.active && m.id !== house.me.id)!.id };
  });
  const [from, setFrom] = useState(suggested.from);
  const [to, setTo] = useState(suggested.to);
  const [amount, setAmount] = useState("");
  const { busy, error, onSubmit } = useTask();
  return (
    <Dialog title="Record payment" onClose={onClose}>
      <form onSubmit={onSubmit(async () => { await act("POST", "/payments", { from, to, amount: readMoney(amount, house.currency), after }); onClose(); })}>
        <MemberSelect label="Who paid?" value={from} onChange={setFrom} include={owing} />
        <MemberSelect label="Who did they pay?" value={to} onChange={setTo} include={owing} />
        <MoneyField label="Amount" value={amount} onChange={setAmount} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>Record payment</button>
      </form>
    </Dialog>
  );
}

function PaymentDialog({ payment, onClose }: { payment: Expense; onClose: () => void }) {
  const { house } = useHouse();
  return (
    <Dialog title="Payment" onClose={onClose}>
      <p>{memberOf(house, payment.payerId).name} paid {memberOf(house, payment.shares[0]!.memberId).name} {money(payment.amount, house.currency)} on {dayMonth(payment.date)}.</p>
      <Remove label="Delete payment" confirm="Delete this payment? The debt it settled comes back." path={`/expenses/${payment.id}`} onDone={onClose} />
    </Dialog>
  );
}

type SplitKind = "equal" | "exact" | "percent";
const kindOf = (split: Split): SplitKind => "equally" in split ? "equal" : "exactly" in split ? "exact" : "percent";

/** The "How is it split?" part of a form, starting from the shares it already has. */
function useSplit({ amount, shares, start, include = [], percentages, payer }: {
  amount: string; shares?: Share[]; start: SplitKind; include?: number[];
  /** Goes beside the first field. */
  payer: ReactNode;
  /** Offers splitting by percentage, starting from these. */
  percentages?: Share[];
}) {
  const { house } = useHouse();
  const { currency } = house;
  const [kind, setKind] = useState(start);
  const [equally, setEqually] = useState(shares?.map((s) => s.memberId) ?? everyone(house));
  const [exactly, setExactly] = useState<Record<number, string>>(() => Object.fromEntries(shares?.map((s) => [s.memberId, moneyInput(s.amount, currency)]) ?? []));
  const [choosing, setChoosing] = useState(() => equally.length !== everyone(house).length || !everyone(house).every((id) => equally.includes(id)));
  const people = house.members.filter((m) => m.active || include.includes(m.id));
  const [percents, setPercents] = useState<Share[]>(() => people.map((m) => ({ memberId: m.id, amount: percentages?.find((s) => s.memberId === m.id)?.amount ?? 0 })));
  const total = parseMoney(amount, currency);
  const entered = people.filter((m) => exactly[m.id]?.trim());
  const left = total - entered.reduce((t, m) => t + parseMoney(exactly[m.id]!, currency), 0);

  const read = (): Split => {
    if (kind === "equal") return { equally };
    if (kind === "percent") return { percentages: percents };
    if (!entered.length) throw new Error("Enter at least one person's share.");
    return { exactly: entered.map((m) => ({ memberId: m.id, amount: readMoney(exactly[m.id]!, currency) })) };
  };
  const fields = (
    <>
      <div className="pair">
        {payer}
        <Field label="How is it split?">
          <select value={kind} onChange={(e) => setKind(e.target.value as SplitKind)}>
            <option value="equal">Equally</option>
            {percentages && <option value="percent">Percentage</option>}
            <option value="exact">Amounts</option>
          </select>
        </Field>
      </div>
      {kind === "equal" && !choosing ? <div className="between"><span>Between everyone</span><button type="button" className="text" aria-label="Change who shares this" onClick={() => setChoosing(true)}>Change</button></div>
        : kind === "equal" ? <MemberChecks legend="Between" value={equally} onChange={setEqually} include={include} /> : kind === "percent" ? <PercentSliders value={percents} onChange={setPercents} total={total} /> : (
        <>
          <div className="shares">
            {people.map((m) => (
              <MoneyField key={m.id} label={m.name} required={false} value={exactly[m.id] ?? ""} onChange={(v) => setExactly({ ...exactly, [m.id]: v })} />
            ))}
          </div>
          {!Number.isNaN(left) && left !== 0 && <p role="status">{left > 0 ? `${money(left, currency)} still to share out.` : `The shares are ${money(-left, currency)} over the total.`}</p>}
        </>
      )}
    </>
  );
  return { read, fields };
}

/** Stays out of the way until someone wants one. */
function NoteField({ value, onChange }: { value: string; onChange: (note: string) => void }) {
  const [open, setOpen] = useState(!!value);
  if (!open) return <button type="button" className="text" onClick={() => setOpen(true)}>Add a note</button>;
  return <Field label="Note"><textarea rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} /></Field>;
}

function ExpenseDialog({ expense, photo, onClose }: { expense: Expense | null; photo?: File; onClose: () => void }) {
  const { house, act } = useHouse();
  const sharers = expense?.shares.map((s) => s.memberId) ?? everyone(house);
  const isEqual = !expense || splitEqually(expense.amount, sharers, expense.payerId)
    .every((s) => expense.shares.find((x) => x.memberId === s.memberId)?.amount === s.amount);
  const [description, setDescription] = useState(expense?.description ?? "");
  const [note, setNote] = useState(expense?.note ?? "");
  const { currency } = house;
  const [amount, setAmount] = useState(expense ? moneyInput(expense.amount, currency) : "");
  const [date, setDate] = useState(expense?.date ?? house.today);
  const [payerId, setPayerId] = useState(expense?.payerId ?? house.me.id);
  /** Base64 for a new photo, null once removed, undefined while unchanged. */
  const [receipt, setReceipt] = useState<string | null | undefined>();
  const [found, setFound] = useState("");
  const { busy, error, onSubmit } = useTask();
  const scan = useTask();
  const started = useRef(false);

  const scanPhoto = (file: File) => scan.run(async () => {
    setFound("");
    const image = await openImage(file);
    const jpeg = toJpeg(shrink(image, 1600), 0.75);
    setReceipt(jpeg);
    let problem = "";
    const byModel = house.vision && await call<ReceiptFacts>("POST", "/receipts/read", { image: jpeg }).catch((e: Error) => { problem = `${e.message} The built-in reader was used instead. `; });
    const facts = byModel || readReceiptText(await readText(image, currency === "KRW"), currency, house.today);
    if (facts.shop) setDescription((d) => d || facts.shop!);
    if (facts.date) setDate(facts.date);
    if (facts.amount) setAmount(moneyInput(facts.amount, currency));
    setFound(problem + (facts.amount ? `Found a total of ${money(facts.amount, currency)}. Check it against the receipt before saving.` : "Couldn't make out the total. The photo is attached, so just type the amount in."));
  });
  useEffect(() => {
    if (!photo || started.current) return;
    started.current = true;
    void scanPhoto(photo);
  });

  const involved = expense ? [expense.payerId, ...sharers] : [];
  const split = useSplit({ amount, shares: expense?.shares, start: isEqual ? "equal" : "exact", include: involved, payer: <MemberSelect label="Who paid?" value={payerId} onChange={setPayerId} include={involved} /> });
  const image = receipt ? `data:image/jpeg;base64,${receipt}` : receipt === undefined && expense?.hasReceipt ? `/api/expenses/${expense.id}/receipt` : null;

  return (
    <Dialog title={expense ? "Edit expense" : "Add expense"} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        await act(expense ? "PUT" : "POST", expense ? `/expenses/${expense.id}` : "/expenses", { description, note, amount: readMoney(amount, currency), date, payerId, split: split.read(), receipt });
        onClose();
      })}>
        <div className="receipt">
          {image && <img src={image} alt="Receipt" />}
          <div className="actions">
            <PhotoButton look="text" label={scan.busy ? "Reading receipt…" : image ? "Scan another" : "Scan receipt"} disabled={scan.busy} onPick={(file) => void scanPhoto(file)} />
            {image && !scan.busy && <button type="button" className="text" onClick={() => { setReceipt(null); setFound(""); }}>Remove photo</button>}
            {expense?.hasReceipt && receipt === undefined && <a href={image!} target="_blank" rel="noreferrer">Open full size</a>}
          </div>
          {found && <p role="status">{found}</p>}
          <ErrorNote>{scan.error}</ErrorNote>
        </div>
        <Field label="What was it for?"><input required maxLength={80} placeholder="Weekly shop" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="pair">
          <MoneyField label="Amount" value={amount} onChange={setAmount} />
          <Field label="Date"><input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        {split.fields}
        <NoteField value={note} onChange={setNote} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy || scan.busy}>{expense ? "Save expense" : "Add expense"}</button>
      </form>
      {expense && <Remove label="Delete expense" confirm={`Delete ${expense.description}? Everyone's balance changes to match.`} path={`/expenses/${expense.id}`} onDone={onClose} />}
    </Dialog>
  );
}

function BillDialog({ bill, onClose }: { bill: Bill | null; onClose: () => void }) {
  const { house, act } = useHouse();
  const [description, setDescription] = useState(bill?.description ?? "");
  const [note, setNote] = useState(bill?.note ?? "");
  const [amount, setAmount] = useState(bill ? moneyInput(bill.amount, house.currency) : "");
  const [day, setDay] = useState(bill?.day ?? 1);
  const [payerId, setPayerId] = useState(bill?.payerId ?? house.me.id);
  const shares = bill ? shareOut(bill.split, bill.amount, bill.payerId) : undefined;
  const percentages = bill && "percentages" in bill.split ? bill.split.percentages
    : bill && "exactly" in bill.split ? apportion(ALL, bill.split.exactly)
    : splitEqually(ALL, bill && "equally" in bill.split ? bill.split.equally : everyone(house), payerId);
  const split = useSplit({ amount, shares, start: bill ? kindOf(bill.split) : "equal", percentages, payer: <MemberSelect label="Who pays it?" value={payerId} onChange={setPayerId} /> });
  const { busy, error, onSubmit } = useTask();
  return (
    <Dialog title={bill ? "Edit monthly bill" : "Add monthly bill"} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        await act(bill ? "PUT" : "POST", bill ? `/bills/${bill.id}` : "/bills", { description, note, amount: readMoney(amount, house.currency), day, payerId, split: split.read() });
        onClose();
      })}>
        <Field label="Bill"><input required maxLength={80} placeholder="Broadband" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="pair">
          <MoneyField label="Amount" value={amount} onChange={setAmount} />
          <Field label="Due on day">
            <select value={day} onChange={(e) => setDay(Number(e.target.value))}>{Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
          </Field>
        </div>
        {day > 28 && <p>In shorter months it's added on the last day.</p>}
        {split.fields}
        <NoteField value={note} onChange={setNote} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>{bill ? "Save bill" : "Add bill"}</button>
      </form>
      {bill && <Remove label="Delete bill" confirm={`Stop adding ${bill.description} each month? Past ones stay in Spending.`} path={`/bills/${bill.id}`} onDone={onClose} />}
    </Dialog>
  );
}
