import { useEffect, useId, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from "react";
import type { Member } from "../shared/types.ts";
import { useHouse, useTask } from "./api.ts";
import { active, money, parseMoney } from "./format.ts";

/** Colours whatever is inside with one housemate's thread. */
export const thread = (hex: string) => ({ "--t": hex }) as CSSProperties;

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  return (
    // Escape and the Close button do the same as this click outside.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onMouseDown={(e) => e.target === ref.current && ref.current.close()}>
      <div className="dialog-body">
        <header>
          <h2 id={id}>{title}</h2>
          <button type="button" className="quiet" onClick={() => ref.current!.close()}>Close</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export const ErrorNote = ({ children }: { children: string }) => (children ? <p className="error" role="alert">{children}</p> : null);

/** Someone's photo framed in their colour, or their initial until they add one. */
export const Avatar = ({ member }: { member: Pick<Member, "name" | "color" | "avatar"> }) => (
  <span className="avatar" style={thread(member.color)} aria-hidden="true">
    {member.avatar ? <img src={`data:image/jpeg;base64,${member.avatar}`} alt="" /> : [...member.name][0]}
  </span>
);

export function PhotoButton({ label, onPick, disabled }: { label: string; onPick: (file: File) => void; disabled?: boolean }) {
  return (
    <label className={`button quiet ${disabled ? "disabled" : ""}`}>
      {label}
      <input type="file" accept="image/*" disabled={disabled} onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) onPick(file);
      }} />
    </label>
  );
}

export const Person = ({ member, you }: { member: Member; you?: boolean }) => (
  <span className="person">{member.avatar ? <Avatar member={member} /> : <i className="thread" style={thread(member.color)} aria-hidden="true" />}{you ? "You" : member.name}</span>
);

export const Check = () => (
  <svg className="check" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8.5l3.5 4 7.5-9" fill="none" stroke="currentColor" strokeWidth="2.4" /></svg>
);

export function MemberSelect({ label, value, onChange, include = [] }: { label: string; value: number; onChange: (id: number) => void; include?: number[] }) {
  const { house } = useHouse();
  const options = house.members.filter((m) => m.active || include.includes(m.id));
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((m) => <option key={m.id} value={m.id}>{m.id === house.me.id ? `${m.name} (you)` : m.name}</option>)}
      </select>
    </Field>
  );
}

export function MemberChecks({ legend, value, onChange, include = [] }: { legend: string; value: number[]; onChange: (ids: number[]) => void; include?: number[] }) {
  const { house } = useHouse();
  return (
    <fieldset className="checks">
      <legend>{legend}</legend>
      {house.members.filter((m) => m.active || include.includes(m.id)).map((m) => (
        <label key={m.id}>
          <input type="checkbox" checked={value.includes(m.id)} onChange={(e) => onChange(e.target.checked ? [...value, m.id] : value.filter((x) => x !== m.id))} />
          <Person member={m} you={m.id === house.me.id} />
        </label>
      ))}
    </fieldset>
  );
}

export function MoneyField({ label, value, onChange, required = true, hint }: { label: string; value: string; onChange: (v: string) => void; required?: boolean; hint?: string }) {
  const { house } = useHouse();
  return (
    <Field label={`${label} (${house.currency})`} hint={hint}>
      <input inputMode="decimal" autoComplete="off" required={required} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

const currencyNames = new Intl.DisplayNames(undefined, { type: "currency" });

export const CurrencySelect = ({ value, onChange }: { value: string; onChange: (code: string) => void }) => (
  <select value={value} onChange={(e) => onChange(e.target.value)}>
    {Intl.supportedValuesOf("currency").map((c) => <option key={c} value={c}>{c}, {currencyNames.of(c)}</option>)}
  </select>
);

/** Text to copy. The clipboard only exists over HTTPS, so it can always be selected by hand too. */
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div className="actions copy">
      <input readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
      {navigator.clipboard && <button type="button" className="quiet" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(value))}>{copied === value ? "Copied" : "Copy"}</button>}
    </div>
  );
}

/** Reads an amount someone typed, or throws a message that says what to fix. */
export function readMoney(text: string, currency: string) {
  const amount = parseMoney(text, currency);
  if (Number.isNaN(amount)) throw new Error(`Enter the amount like ${money(1250, currency).replace(/[^\d.,]/g, "")}, without symbols or spaces.`);
  return amount;
}

/** A delete button that asks once more in place. */
export function Remove({ label, confirm, path, onDone }: { label: string; confirm: string; path: string; onDone?: () => void }) {
  const { act } = useHouse();
  const { busy, error, run } = useTask();
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" className="quiet" onClick={() => setAsking(true)}>{label}</button>;
  return (
    <div className="confirm">
      <p>{confirm}</p>
      <div className="actions">
        <button type="button" className="danger" disabled={busy} onClick={() => run(async () => { await act("DELETE", path); onDone?.(); })}>{label}</button>
        <button type="button" className="quiet" onClick={() => setAsking(false)}>Keep it</button>
      </div>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

export const everyone = (house: Parameters<typeof active>[0]) => active(house).map((m) => m.id);
