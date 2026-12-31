import { useEffect, useId, useRef, useState, type ChangeEvent, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import type { Member } from "../shared/types.ts";
import { useHouse, useTask } from "./api.ts";
import { active, money, parseMoney } from "./format.ts";

/** Colours whatever is inside with one housemate's thread. */
export const thread = (hex: string) => ({ "--t": hex }) as CSSProperties;

const ICONS = {
  close: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  edit: "M5 19l1-4L16 5l3 3L9 18z",
  locked: "M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11",
  unlocked: "M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0",
};

export const Icon = ({ name }: { name: keyof typeof ICONS }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>
);

export const IconButton = ({ icon, label, ...rest }: { icon: keyof typeof ICONS; label: string } & ComponentProps<"button">) => (
  <button type="button" className="bare" aria-label={label} title={label} {...rest}><Icon name={icon} /></button>
);

/** The page's one way to add something. On a phone it floats in the corner. */
export const AddButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button className="add quiet" onClick={onClick}><Icon name="plus" /><span>{label}</span></button>
);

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
          <IconButton icon="close" label="Close" onClick={() => ref.current!.close()} />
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
export const Avatar = ({ member, letters = [...member.name][0]! }: { member: Pick<Member, "name" | "color" | "avatar">; letters?: string }) => (
  <span className="avatar" style={{ ...thread(member.color), ...([...letters].length > 1 && { fontSize: [...letters].length > 2 ? ".65em" : ".85em" }) }} aria-hidden="true">
    {member.avatar ? <img src={`data:image/jpeg;base64,${member.avatar}`} alt="" /> : letters}
  </span>
);

export function PhotoButton({ label, onPick, disabled, look = "quiet", children }: { label: string; onPick: (file: File) => void; disabled?: boolean; look?: "quiet" | "text" | "row"; children?: ReactNode }) {
  return (
    <label className={`button ${look} ${disabled ? "disabled" : ""}`}>
      <span>{label}</span>{children}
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
export function Remove({ label, confirm, path, revision, onDone }: { label: string; confirm: string; path: string; revision?: number; onDone?: () => void }) {
  const { act } = useHouse();
  const { busy, error, run } = useTask();
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" className="text" onClick={() => setAsking(true)}>{label}</button>;
  return (
    <div className="confirm">
      <p>{confirm}</p>
      <div className="actions">
        <button type="button" className="danger" disabled={busy} onClick={() => run(async () => { await act("DELETE", path, undefined, { revision }); onDone?.(); })}>{label}</button>
        <button type="button" className="quiet" onClick={() => setAsking(false)}>Keep it</button>
      </div>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

export const everyone = (house: Parameters<typeof active>[0]) => active(house).map((m) => m.id);
