import { useEffect, useState, type ReactNode } from "react";
import type { Invite, Session } from "../shared/types.ts";
import { call, useTask } from "./api.ts";
import { ColorPicker, firstFree } from "./ColorPicker.tsx";
import { CurrencySelect, ErrorNote, Field, thread } from "./ui.tsx";

const SKY = "#7dbbf2";

/** The form beside a hanging tea towel, woven in the colour being picked. */
const Towel = ({ color, children }: { color: string; children: ReactNode }) => (
  <div className="entry">
    <div className="towel" style={thread(color)} aria-hidden="true" />
    <main>{children}</main>
  </div>
);

const NewPassword = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <Field label="Password" hint="At least 8 characters.">
    <input type="password" autoComplete="new-password" minLength={8} required value={value} onChange={(e) => onChange(e.target.value)} />
  </Field>
);

const NameField = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <Field label="Your name" hint="You'll sign in with this.">
    <input autoComplete="username" maxLength={24} required value={value} onChange={(e) => onChange(e.target.value)} />
  </Field>
);

function guessCurrency() {
  const region = new Intl.Locale(navigator.language).maximize().region ?? "";
  const known: Record<string, string> = { GB: "GBP", US: "USD", CA: "CAD", AU: "AUD", NZ: "NZD", JP: "JPY", CH: "CHF", SE: "SEK", NO: "NOK", DK: "DKK", PL: "PLN", IN: "INR", SG: "SGD", HK: "HKD", KR: "KRW", BR: "BRL", MX: "MXN", ZA: "ZAR" };
  return known[region] ?? "EUR";
}

export function Setup({ needsCode, onDone }: { needsCode: boolean; onDone: () => void }) {
  const [form, setForm] = useState({
    code: "", houseName: "", name: "", password: "", color: firstFree([]), currency: guessCurrency(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const { busy, error, onSubmit } = useTask();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <Towel color={form.color}>
      <h1>Set up your house</h1>
      <p>You'll be the host: you can invite housemates and reset their passwords.</p>
      <form onSubmit={onSubmit(async () => { await call("POST", "/setup", form); onDone(); })}>
        {needsCode && (
          <Field label="Setup code" hint="It's in the server's log. It proves this house is yours to set up.">
            <input required autoComplete="off" autoCapitalize="none" spellCheck={false} value={form.code} onChange={(e) => set({ code: e.target.value })} />
          </Field>
        )}
        <Field label="What do you call the house?" hint="A nickname is best. Anyone you send an invite link to can see it.">
          <input maxLength={40} required placeholder="The Ping Pong House" value={form.houseName} onChange={(e) => set({ houseName: e.target.value })} />
        </Field>
        <Field label="Currency">
          <CurrencySelect value={form.currency} onChange={(currency) => set({ currency })} />
        </Field>
        <NameField value={form.name} onChange={(name) => set({ name })} />
        <NewPassword value={form.password} onChange={(password) => set({ password })} />
        <ColorPicker value={form.color} taken={[]} onChange={(color) => set({ color })} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>Set up house</button>
      </form>
    </Towel>
  );
}

export function Login({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const { busy, error, onSubmit } = useTask();
  return (
    <Towel color={SKY}>
      <h1>Sign in to Hearth</h1>
      <form onSubmit={onSubmit(async () => {
        await call("POST", "/login", { name, password });
        if (!(await call<Session>("GET", "/session")).signedIn) throw new Error("Your browser didn't keep you signed in. Allow cookies for this address, then try again.");
        onDone();
      })}>
        <Field label="Your name"><input autoComplete="username" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Password" hint="Forgotten it? Ask the host for a reset link.">
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>Sign in</button>
      </form>
    </Towel>
  );
}

export function Join({ token, onDone }: { token: string; onDone: () => void }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [problem, setProblem] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [color, setColor] = useState(SKY);
  const { busy, error, onSubmit } = useTask();
  useEffect(() => {
    call<Invite>("GET", `/invites/${token}`).then(
      (i) => { setInvite(i); setColor(firstFree(i.takenColors)); },
      (e: Error) => setProblem(e.message),
    );
  }, [token]);
  if (problem) return <Towel color={SKY}><h1>This link doesn't work</h1><p>{problem}</p><p><a href="/">Go to sign in</a></p></Towel>;
  if (!invite) return null;
  return (
    <Towel color={color}>
      <h1>{invite.resetFor ? `Choose a new password, ${invite.resetFor}` : `Join ${invite.houseName}`}</h1>
      <form onSubmit={onSubmit(async () => { await call("POST", `/invites/${token}`, invite.resetFor ? { password } : { name, password, color }); onDone(); })}>
        {!invite.resetFor && <NameField value={name} onChange={setName} />}
        <NewPassword value={password} onChange={setPassword} />
        {!invite.resetFor && <ColorPicker value={color} taken={invite.takenColors} onChange={setColor} />}
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>{invite.resetFor ? "Save password" : "Join house"}</button>
      </form>
    </Towel>
  );
}
