import { useEffect, useRef, useState, type ReactNode } from "react";
import { ALL, apportion, shareOut, splitEqually, type Share, type Split } from "../shared/money.ts";
import type { Transfer } from "../shared/money.ts";
import { payOptions } from "../shared/pay.ts";
import { readReceiptText, type ReceiptFacts } from "../shared/receipt.ts";
import type { Bill, Expense, House, PaymentItem } from "../shared/types.ts";
import { useHouse, useOperationKey, useTask } from "./api.ts";
import { dayMonth, memberOf, money, moneyInput, monthYear, nameOf, parseMoney } from "./format.ts";
import { History } from "./History.tsx";
import { PercentSliders } from "./PercentSliders.tsx";
import { openImage, shrink, toJpeg } from "./photo.ts";
import { readText } from "./scan.ts";
import { AddButton, CopyField, Dialog, ErrorNote, everyone, Field, Icon, MemberChecks, MemberSelect, MoneyField, PhotoButton, readMoney, Remove } from "./ui.tsx";

export function MoneyPage() {
  const { house } = useHouse();
  const [expense, setExpense] = useState<Expense | "new" | null>(null);
  const [photo, setPhoto] = useState<File | undefined>();
  // Kept as it was when opened: the page refreshes underneath, and someone may already have sent this amount.
  const [payment, setPayment] = useState<Transfer | "other" | null>(null);
  const [adding, setAdding] = useState(false);
  const [listing, setListing] = useState(false);
  const [bill, setBill] = useState<Bill | "new" | null>(null);
  const cash = (n: number) => money(n, house.currency);
  const scan = (file: File) => { setAdding(false); setPhoto(file); setExpense("new"); };
  const nextBill = house.bills.map((b) => b.nextOn).toSorted()[0];
  const balance = house.balances.find((b) => b.memberId === house.me.id)!.amount;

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
          <div className="between"><h2>Spending</h2><History /></div>
          <Spending key={`${house.me.id}:${house.version}`} onOpen={setExpense} />
        </section>
        <div>
          {house.transfers.length > 0 && (
            <section>
              <h2 className="wide">To settle up</h2>
              <ul className="rows">
                {house.transfers.toSorted((a, b) => Number(b.from === house.me.id) - Number(a.from === house.me.id)).map((t) => (
                  <li key={`${t.from}-${t.to}`}>
                    {t.from === house.me.id
                      ? <div className="row"><span>{whoPays(house, t)}<b>{cash(t.amount)}</b></span><button aria-label={`Settle up with ${memberOf(house, t.to).name}`} onClick={() => setPayment(t)}>Settle up</button></div>
                      : <button className="row" onClick={() => setPayment(t)}><span>{whoPays(house, t)}</span><b>{cash(t.amount)}</b><Icon name="next" /></button>}
                  </li>
                ))}
              </ul>
              <button className="text wide" onClick={() => setPayment("other")}>Record another payment</button>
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
            {house.transfers.length > 0 && <button className="row" onClick={() => { setAdding(false); setPayment("other"); }}><span>Payment between housemates</span><Icon name="next" /></button>}
          </div>
        </Dialog>
      )}
      {listing && <Dialog title="Monthly bills" onClose={() => setListing(false)}><Bills onOpen={setBill} /></Dialog>}
      {payment && <RecordPayment transfer={payment === "other" ? null : payment} onClose={() => setPayment(null)} />}
      {expense && (expense !== "new" && expense.isPayment
        ? <PaymentDialog payment={expense} onClose={() => setExpense(null)} />
        : <ExpenseDialog expense={expense === "new" ? null : expense} photo={photo} onClose={() => { setExpense(null); setPhoto(undefined); }} />)}
      {bill && <BillDialog bill={bill === "new" ? null : bill} onClose={() => setBill(null)} />}
    </>
  );
}

/** A new house version starts a fresh list, including when an older page is still on its way. */
function Spending({ onOpen }: { onOpen: (e: Expense) => void }) {
  const { house, request } = useHouse();
  const { busy, error, run } = useTask();
  type Page = Pick<House, "expenses" | "moreExpenses">;
  const [{ expenses, moreExpenses }, setPage] = useState<Page>(() => ({ expenses: house.expenses, moreExpenses: house.moreExpenses }));
  if (!expenses.length) return <p>Nothing yet. Add the first thing someone paid for on everyone's behalf.</p>;

  const older = () => run(async () => {
    const last = expenses.at(-1)!;
    const next = await request<Page>("GET", `/expenses?beforeDate=${last.date}&beforeId=${last.id}&version=${house.version}`);
    setPage({ expenses: expenses.concat(next.expenses), moreExpenses: next.moreExpenses });
  });
  const months = Map.groupBy(expenses, (e) => monthYear(e.date));
  return (
    <>
      {[...months].map(([month, items]) => (
        <div key={month}>
          <h3>{month}</h3>
          <ul className="rows">
            {items.map((e) => {
              const mine = e.shares.find((s) => s.memberId === house.me.id)?.amount ?? 0;
              return (
                <li key={e.id}>
                  <button className="row" onClick={() => onOpen(e)}>
                    <time dateTime={e.date}>{dayMonth(e.date)}</time>
                    <span>
                      {e.isPayment ? `${nameOf(house, e.payerId)} paid ${e.shares[0]!.memberId === house.me.id ? "you" : memberOf(house, e.shares[0]!.memberId).name} back` : e.description}
                      {!e.isPayment && <small>{nameOf(house, e.payerId)} paid, {!mine ? "none of it yours" : mine === e.amount ? "all yours" : `your share ${money(mine, house.currency)}`}</small>}
                      {e.note && <small className="note">{e.note}</small>}
                    </span>
                    <b>{money(e.amount, house.currency)}</b>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {moreExpenses && <button className="text" disabled={busy} onClick={older}>{busy ? "Loading older spending…" : "Show older spending"}</button>}
      <ErrorNote>{error}</ErrorNote>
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

function WaysToPay({ to, amount }: { to: number; amount: number }) {
  const { house, fromCache } = useHouse();
  const [zelle, setZelle] = useState(false);
  const payee = memberOf(house, to);
  const options = payOptions(payee, amount, house.currency, "Settling up on Hearth");
  return (
    <>
      {options.length > 0 && (
        <div className="actions">
          {options.map((o) => o.url
            ? <a key={o.service} className="button" aria-label={`Pay ${payee.name} with ${o.service}`} href={o.url} target="_blank" rel="noopener noreferrer">{o.service}</a>
            : <button type="button" key={o.service} aria-label={`Pay ${payee.name} with ${o.service}`} aria-expanded={zelle} onClick={() => setZelle(!zelle)}>{o.service}</button>)}
        </div>
      )}
      {zelle && payee.zelle && (
        <>
          <p>Zelle only works inside your bank's app, so it can't be opened from here. Send this amount to this person there:</p>
          <CopyField label="Zelle amount" value={moneyInput(amount, "USD")} />
          <CopyField label="Zelle email or phone" value={payee.zelle} />
        </>
      )}
      {!(payee.paypal || payee.venmo || payee.zelle) && (
        <small>{fromCache ? "Connect to Hearth to see how to pay." : `${payee.name} hasn't added PayPal, Venmo or Zelle yet.`}</small>
      )}
    </>
  );
}

/** Keep the list the person saw, even as the household refreshes underneath it. */
function usePaymentItems(transfer: Transfer | null) {
  const { request } = useHouse();
  const [items, setItems] = useState<PaymentItem[] | null>(null);
  const { run, error } = useTask();
  const started = useRef(false);
  useEffect(() => {
    if (!transfer || started.current) return;
    started.current = true;
    const { from, to, amount } = transfer;
    void run(async () => setItems(await request<PaymentItem[]>("GET", `/payment-items?from=${from}&to=${to}&amount=${amount}`)));
  });
  return { items, error };
}

function PaymentChecklist({ items, excluded, onChange }: {
  items: PaymentItem[]; excluded: Set<number>; onChange: (ids: Set<number>) => void;
}) {
  const { house } = useHouse();
  const toggle = (id: number) => {
    const next = new Set(excluded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  return (
    <fieldset className="payment-items">
      <legend>What’s included?</legend>
      <button type="button" className="text" onClick={() => onChange(new Set(excluded.size ? [] : items.map((i) => i.id)))}>
        {excluded.size ? "Select all" : "Clear all"}
      </button>
      <div>
        {items.map((item) => (
          <label key={item.id} className="row">
            <input type="checkbox" checked={!excluded.has(item.id)} onChange={() => toggle(item.id)} />
            <span>{item.description}<small><time dateTime={item.date}>{dayMonth(item.date)}</time>{item.amount < item.share && ` · left of ${money(item.share, house.currency)}`}</small></span>
            <b>{money(item.amount, house.currency)}</b>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A suggestion fixes the two people, not how much they actually paid. */
function RecordPayment({ transfer, onClose }: { transfer: Transfer | null; onClose: () => void }) {
  const { house, act } = useHouse();
  // A refresh underneath the form mustn't hide a duplicate or reinterpret the amount.
  const [after] = useState(house.ledger);
  const [currency] = useState(house.currency);
  const key = useOperationKey();
  // Both people come from the same suggestion, so that the money goes the right way.
  const [suggested] = useState(() => {
    if (transfer) return transfer;
    const mine = house.transfers.find((t) => t.from === house.me.id) ?? house.transfers.find((t) => t.to === house.me.id) ?? house.transfers[0];
    return mine ?? { from: house.me.id, to: house.members.find((m) => m.active && m.id !== house.me.id)!.id };
  });
  const [from, setFrom] = useState(suggested.from);
  const [to, setTo] = useState(suggested.to);
  const owing = transfer ? [] : house.balances.filter((b) => b.amount || b.memberId === from || b.memberId === to).map((b) => b.memberId);
  const [text, setText] = useState(() => transfer ? moneyInput(transfer.amount, currency) : "");
  const [note, setNote] = useState("");
  const { busy, error, onSubmit, clearError } = useTask();
  const { items, error: loadError } = usePaymentItems(transfer);
  const [manual, setManual] = useState(false);
  const [excluded, setExcluded] = useState(() => new Set<number>());
  const byItem = !manual && !!items?.length;
  const amount = byItem ? items.reduce((sum, i) => excluded.has(i.id) ? sum : sum + i.amount, 0) : parseMoney(text, currency);
  const current = transfer && house.transfers.some((x) => x.from === from && x.to === to && x.amount === transfer.amount);
  const valid = Number.isSafeInteger(amount) && amount > 0 && (!transfer || amount <= transfer.amount);
  const remaining = current && valid ? -house.balances.find((b) => b.memberId === from)!.amount - amount : 0;
  const title = transfer ? whoPays(house, transfer) : "Record payment";
  if (house.currency !== currency) {
    return <Dialog title={title} onClose={onClose}><p role="alert">The house currency changed to {house.currency}. Reopen the payment and check the amount.</p></Dialog>;
  }
  if (transfer && !items && !manual) {
    return (
      <Dialog title={title} onClose={onClose}>
        {loadError ? <ErrorNote>{loadError}</ErrorNote> : <p role="status">Loading expenses…</p>}
        {loadError && <button className="text" onClick={() => setManual(true)}>Enter amount instead</button>}
      </Dialog>
    );
  }
  const submit = onSubmit(async () => {
    const selected = byItem ? items.filter((i) => !excluded.has(i.id)).map(({ id, revision, amount }) => ({ id, revision, amount })) : undefined;
    await act("POST", "/payments", { from, to, amount, note, currency, after, items: selected }, { key: key() });
    onClose();
  });
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit}>
        {!transfer && (
          <>
            <MemberSelect label="Who paid?" value={from} onChange={setFrom} include={owing} />
            <MemberSelect label="Who did they pay?" value={to} onChange={setTo} include={owing} />
          </>
        )}
        {byItem
          ? <PaymentChecklist items={items} excluded={excluded} onChange={(ids) => { setExcluded(ids); clearError(); }} />
          : <MoneyField label="Amount" value={text} onChange={(v) => { setText(v); clearError(); }}
              hint={transfer ? `Enter all or part of ${money(transfer.amount, currency)}.` : undefined} />}
        {items && items.length > 0 && (
          <div className="between">
            <button type="button" className="text" onClick={() => {
              if (byItem) setText(amount ? moneyInput(amount, currency) : "");
              setManual(byItem);
              clearError();
            }}>{byItem ? "Enter amount instead" : "Choose expenses instead"}</button>
            {byItem && <b aria-live="polite">{money(amount, currency)}</b>}
          </div>
        )}
        {!byItem && text && !valid && <ErrorNote>{transfer && amount > transfer.amount
          ? `Enter ${money(transfer.amount, currency)} or less.`
          : `Enter an amount above zero, like ${moneyInput(1250, currency)}.`}</ErrorNote>}
        {transfer && !current && <p role="status">This has changed since you opened it. Only mark it as paid if the money was already sent.</p>}
        {byItem && !amount && <p role="status">Choose at least one expense.</p>}
        {remaining > 0 && <p role="status">{from === house.me.id ? "You’ll still owe" : `${memberOf(house, from).name} will still owe`} <b>{money(remaining, currency)}</b> after this payment.</p>}
        {current && valid && from === house.me.id && <WaysToPay to={to} amount={amount} />}
        <NoteField value={note} onChange={setNote} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={!valid || busy}>{!transfer ? "Record payment" : valid ? `Mark ${money(amount, currency)} as paid` : "Mark as paid"}</button>
      </form>
    </Dialog>
  );
}

function PaymentDialog({ payment, onClose }: { payment: Expense; onClose: () => void }) {
  const { house } = useHouse();
  return (
    <Dialog title="Payment" onClose={onClose}>
      <p>{memberOf(house, payment.payerId).name} paid {memberOf(house, payment.shares[0]!.memberId).name} {money(payment.amount, house.currency)} on {dayMonth(payment.date)}.</p>
      {payment.note && <p className="note-body">{payment.note}</p>}
      <Remove label="Delete payment" confirm="Delete this payment? The debt it settled comes back." path={`/expenses/${payment.id}`} revision={payment.revision} onDone={onClose} />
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
  const current = everyone(house);
  const [members] = useState(current);
  const changed = current.length !== members.length || current.some((id) => !members.includes(id));
  const [kind, setKind] = useState(start);
  const [equally, setEqually] = useState(() => shares?.map((s) => s.memberId) ?? members);
  const [exactly, setExactly] = useState<Record<number, string>>(() => Object.fromEntries(shares?.map((s) => [s.memberId, moneyInput(s.amount, currency)]) ?? []));
  const [choosing, setChoosing] = useState(() => equally.length !== members.length || !members.every((id) => equally.includes(id)));
  const people = house.members.filter((m) => members.includes(m.id) || include.includes(m.id));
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
  const fields = changed ? (
    <p role="alert">Someone joined or left the house. Close and reopen this form to check who pays and how the cost is split.</p>
  ) : (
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
  return { read, fields, members, changed };
}

/** Stays out of the way until someone wants one. */
function NoteField({ value, onChange }: { value: string; onChange: (note: string) => void }) {
  const [open, setOpen] = useState(!!value);
  if (!open) return <button type="button" className="text" onClick={() => setOpen(true)}>Add a note</button>;
  return <Field label="Note"><textarea rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} /></Field>;
}

function ExpenseDialog({ expense, photo, onClose }: { expense: Expense | null; photo?: File; onClose: () => void }) {
  const { house, act, request } = useHouse();
  const key = useOperationKey();
  const sharers = expense?.shares.map((s) => s.memberId) ?? everyone(house);
  const isEqual = !expense || splitEqually(expense.amount, sharers, expense.payerId)
    .every((s) => expense.shares.find((x) => x.memberId === s.memberId)?.amount === s.amount);
  const [note, setNote] = useState(expense?.note ?? "");
  const [currency] = useState(house.currency);
  // Stored and hand-entered values belong to the user. Everything else comes from the latest photo.
  const [manualShop, setDescription] = useState(expense?.description);
  const [manualAmount, setAmount] = useState(expense ? moneyInput(expense.amount, currency) : undefined);
  const [manualDate, setDate] = useState(expense?.date);
  const [scanned, setScanned] = useState<ReceiptFacts>();
  const description = manualShop ?? scanned?.shop ?? "";
  const amount = manualAmount ?? (scanned?.amount ? moneyInput(scanned.amount, currency) : "");
  const date = manualDate ?? scanned?.date ?? house.today;
  const [payerId, setPayerId] = useState(expense?.payerId ?? house.me.id);
  /** Base64 for a new photo, null once removed, undefined while unchanged. */
  const [receipt, setReceipt] = useState<string | null | undefined>();
  const [found, setFound] = useState("");
  const { busy, error, onSubmit } = useTask();
  const scan = useTask();
  const started = useRef(false);
  const [pending, setPending] = useState<{ file: File; provider: string } | null>(null);

  const scanPhoto = (file: File, attach: boolean, provider?: string) => scan.run(async () => {
    setPending(null);
    setFound("");
    const image = await openImage(file);
    setScanned(undefined);
    if (!attach) setReceipt((current) => current === null ? null : undefined);
    try {
      let problem = "";
      let facts: ReceiptFacts | undefined;
      if (attach) {
        const jpeg = toJpeg(shrink(image, 1600), 0.75);
        setReceipt(jpeg);
        if (provider) {
          facts = await request<ReceiptFacts>("POST", "/receipts/read", { image: jpeg, provider, currency }).catch((e: Error) => {
            problem = `${e.message} The built-in reader was used instead. `;
            return undefined;
          });
        }
      }
      if (!facts) {
        const text = await readText(image, currency === "KRW").catch((e: Error) => {
          if (attach) throw e;
          throw new Error("Couldn't read the receipt on this device. Type the details in instead.");
        });
        facts = readReceiptText(text, currency, house.today);
      }
      setScanned(facts);
      const { amount: total } = facts;
      setFound(problem + (total ? `Found a total of ${money(total, currency)}. Check it against the receipt before saving.` : "Couldn't make out the total. Type the amount in instead."));
    } finally {
      image.close();
    }
  });

  const pick = (file: File) => {
    if (house.vision) {
      scan.clearError();
      setFound("");
      setPending({ file, provider: house.vision.url });
    } else void scanPhoto(file, true);
  };
  useEffect(() => {
    if (!photo || started.current) return;
    started.current = true;
    pick(photo);
  });

  const involved = expense ? [expense.payerId, ...sharers] : [];
  const split = useSplit({ amount, shares: expense?.shares, start: isEqual ? "equal" : "exact", include: involved, payer: <MemberSelect label="Who paid?" value={payerId} onChange={setPayerId} include={involved} /> });
  const image = receipt ? `data:image/jpeg;base64,${receipt}` : receipt === undefined && expense?.hasReceipt ? `/api/expenses/${expense.id}/receipt` : null;
  if (currency !== house.currency) {
    return (
      <Dialog title={expense ? "Edit expense" : "Add expense"} onClose={onClose}>
        <p role="alert">The house currency changed from {currency} to {house.currency}. Reopen the expense and check the amount.</p>
      </Dialog>
    );
  }

  return (
    <Dialog title={expense ? "Edit expense" : "Add expense"} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        if (split.changed || pending || scan.busy) return;
        const data = { description, note, amount: readMoney(amount, currency), currency, date, payerId, split: split.read(), members: split.members, receipt };
        if (expense) await act("PUT", `/expenses/${expense.id}`, data, { revision: expense.revision });
        else await act("POST", "/expenses", data, { key: key() });
        onClose();
      })}>
        <div className="receipt">
          {image && <img src={image} alt="Receipt" />}
          {pending ? (
            <>
              <p>Hearth can send this receipt to <b style={{ overflowWrap: "anywhere" }}>{new URL(pending.provider).origin}</b> to read it, or read it on this device without uploading it.</p>
              <div className="actions">
                <button type="button" onClick={() => void scanPhoto(pending.file, false)}>Read on this device only</button>
                <button type="button" className="quiet" onClick={() => void scanPhoto(pending.file, true, pending.provider)}>Send for reading</button>
                <button type="button" className="text" onClick={() => setPending(null)}>Cancel</button>
              </div>
            </>
          ) : (
            <div className="actions">
              <PhotoButton look="text" label={scan.busy ? "Reading receipt…" : image ? "Scan another" : "Scan receipt"} disabled={scan.busy} onPick={pick} />
              {image && !scan.busy && <button type="button" className="text" onClick={() => { setReceipt(null); setFound(""); }}>Remove photo</button>}
              {expense?.hasReceipt && receipt === undefined && <a href={image!} target="_blank" rel="noreferrer">Open full size</a>}
            </div>
          )}
          {receipt && <small>Saving shares this photo with your housemates. It stays in History even if you delete the expense.</small>}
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
        <button disabled={busy || scan.busy || !!pending || split.changed}>{expense ? "Save expense" : "Add expense"}</button>
      </form>
      {expense && <Remove label="Delete expense" confirm={`Delete ${expense.description}? Everyone's balance changes to match.`} path={`/expenses/${expense.id}`} revision={expense.revision} onDone={onClose} />}
    </Dialog>
  );
}

function BillDialog({ bill, onClose }: { bill: Bill | null; onClose: () => void }) {
  const { house, act } = useHouse();
  const key = useOperationKey();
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
        if (split.changed) return;
        const data = { description, note, amount: readMoney(amount, house.currency), day, payerId, split: split.read(), members: split.members };
        if (bill) await act("PUT", `/bills/${bill.id}`, data, { revision: bill.revision });
        else await act("POST", "/bills", data, { key: key() });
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
        <button disabled={busy || split.changed}>{bill ? "Save bill" : "Add bill"}</button>
      </form>
      {bill && <Remove label="Delete bill" confirm={`Stop adding ${bill.description} each month? Past ones stay in Spending.`} path={`/bills/${bill.id}`} revision={bill.revision} onDone={onClose} />}
    </Dialog>
  );
}
