import { useEffect, useState } from "react";
import type { Member } from "../shared/types.ts";
import { ApiError, call, useHouse, useTask } from "./api.ts";
import { active, memberOf } from "./format.ts";
import { ColorPicker } from "./ColorPicker.tsx";
import { openImage, square, toJpeg } from "./photo.ts";
import { isOn, turnOff, turnOn, whyNot } from "./push.ts";
import { forget } from "./saved.ts";
import { VisionSettings } from "./VisionSettings.tsx";
import { Avatar, CopyField, CurrencySelect, Dialog, ErrorNote, Field, Icon, Person, PhotoButton, Remove } from "./ui.tsx";

export function HousePage() {
  const { house } = useHouse();
  const me = memberOf(house, house.me.id);
  const [link, setLink] = useState<{ url: string; about: string } | null>(null);
  const [picked, setPicked] = useState<Member | null>(null);
  const [setting, setSetting] = useState<keyof typeof SETTINGS | null>(null);
  const { busy, error, run } = useTask();
  const leaving = useTask();
  const makeLink = (path: string, about: string) => run(async () => {
    const r = await call<{ path: string }>("POST", path);
    setLink({ url: location.origin + r.path, about });
  });
  return (
    <>
      <div className="page-head">
        <h1>{house.name}</h1>
        <ErrorNote>{error}</ErrorNote>
      </div>
      <div className="columns even">
        <section>
          <h2>Housemates</h2>
          <ul className="rows">
            {active(house).map((m) => (
              <li key={m.id}>
                {me.isHost && m.id !== me.id
                  ? <button className="row" onClick={() => setPicked(m)}><span><Person member={m} /></span><Icon name="next" /></button>
                  : <div className="row"><span><Person member={m} /></span>{m.isHost && <small>Host</small>}</div>}
              </li>
            ))}
          </ul>
          {me.isHost && <button className="text" disabled={busy} onClick={() => makeLink("/invites", "Send this to your new housemate.")}>Invite housemate</button>}
        </section>
        <section>
          <h2>Settings</h2>
          <ul className="rows">
            {(Object.keys(SETTINGS) as (keyof typeof SETTINGS)[]).filter((s) => s === "you" || me.isHost).map((s) => (
              <li key={s}><button className="row" onClick={() => setSetting(s)}><span>{SETTINGS[s].title}</span><Icon name="next" /></button></li>
            ))}
          </ul>
          <DeviceReminders />
          <button className="text" disabled={leaving.busy} onClick={() => leaving.run(signOut)}>Sign out</button>
          <ErrorNote>{leaving.error}</ErrorNote>
        </section>
      </div>
      {setting && <Dialog title={SETTINGS[setting].title} onClose={() => setSetting(null)}>{SETTINGS[setting].form}</Dialog>}
      {picked && (
        <Dialog title={picked.name} onClose={() => setPicked(null)}>
          <button className="quiet" disabled={busy} onClick={() => { setPicked(null); void makeLink(`/members/${picked.id}/reset`, `Send this to ${picked.name} to choose a new password.`); }}>Reset password</button>
          <Remove label="Remove from the house" confirm={`Remove ${picked.name} from the house? Their turns and share of the bills pass to everyone else, and past spending stays.`} path={`/members/${picked.id}`} onDone={() => setPicked(null)} />
        </Dialog>
      )}
      {link && (
        <Dialog title="Your link" onClose={() => setLink(null)}>
          <p>{link.about} It works once, within 7 days.</p>
          <CopyField label="Link" value={link.url} />
        </Dialog>
      )}
    </>
  );
}

async function signOut() {
  // Only the server can end a sign-in, and that ends its reminders too.
  await call("POST", "/logout").catch((e) => {
    if (!(e instanceof ApiError) || e.status !== 401) throw new Error("Hearth can't be reached, so you're still signed in. Try again when you're connected.");
  });
  forget();
  location.assign("/");
}

function DeviceReminders() {
  const { house } = useHouse();
  const [on, setOn] = useState<boolean | null>(null);
  const { busy, error, run } = useTask();
  const problem = whyNot();
  useEffect(() => { void isOn().then(setOn, () => setOn(false)); }, []);
  if (problem) return <small>{problem}</small>;
  const change = (to: boolean) => run(async () => {
    if (!to) { await turnOff(); return setOn(false); }
    await turnOn();
    setOn(true);
    await call("POST", "/push/test");
  });
  return (
    <div className="device">
      <label className="switch"><span>Remind me on this device</span><input type="checkbox" role="switch" checked={!!on} aria-checked={!!on} disabled={on === null || busy} onChange={(e) => change(e.target.checked)} /></label>
      {on && <small>Your chores and low supplies, once a day at {String(house.reminderHour).padStart(2, "0")}:00 house time.{house.me.ntfyTopic && " You also get these through ntfy, so you may want only one of them."}</small>}
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

const SETTINGS = {
  you: { title: "You and how you get paid", form: <YourSettings /> },
  house: { title: "House settings", form: <HouseSettings /> },
  scanning: { title: "Receipt scanning", form: <VisionSettings /> },
};

function HouseSettings() {
  const { house, act } = useHouse();
  const [name, setName] = useState(house.name);
  const [currency, setCurrency] = useState(house.currency);
  const [timezone, setTimezone] = useState(house.timezone);
  const [reminderHour, setReminderHour] = useState(house.reminderHour);
  const [saved, setSaved] = useState(false);
  const { busy, error, onSubmit } = useTask();
  const zones = [...new Set([house.timezone, "UTC", ...Intl.supportedValuesOf("timeZone")])];
  return (
    <form onChange={() => setSaved(false)} onSubmit={onSubmit(async () => { await act("PUT", "/house", { name, currency, timezone, reminderHour }); setSaved(true); })}>
      <Field label="House name" hint="A nickname is best. Anyone you send an invite link to can see it."><input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="Currency" hint={currency === house.currency ? undefined : "Amounts keep their numbers. Only the currency changes."}>
        <CurrencySelect value={currency} onChange={setCurrency} />
      </Field>
      <Field label="Timezone"><select value={timezone} onChange={(e) => setTimezone(e.target.value)}>{zones.map((z) => <option key={z}>{z}</option>)}</select></Field>
      <Field label="Send reminders at">
        <select value={reminderHour} onChange={(e) => setReminderHour(Number(e.target.value))}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select>
      </Field>
      <ErrorNote>{error}</ErrorNote>
      <button disabled={busy}>{saved ? "Saved" : "Save house settings"}</button>
    </form>
  );
}

const plain = { maxLength: 100, autoComplete: "off", autoCapitalize: "none", spellCheck: false } as const;

function YourSettings() {
  const { house, act } = useHouse();
  const me = memberOf(house, house.me.id);
  // Only sent once edited, or saving something else in an old tab would undo a newer name.
  const [newName, setNewName] = useState<string | null>(null);
  const name = newName ?? me.name;
  const [color, setColor] = useState(me.color);
  const [avatar, setAvatar] = useState(me.avatar);
  const [topic, setTopic] = useState(house.me.ntfyTopic ?? "");
  const [pay, setPay] = useState({ paypal: me.paypal ?? "", venmo: me.venmo ?? "", zelle: me.zelle ?? "" });
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [saved, setSaved] = useState(false);
  const [tested, setTested] = useState(false);
  const save = useTask();
  const test = useTask();
  const photo = useTask();
  const taken = active(house).filter((m) => m.id !== me.id).map((m) => m.color);
  const server = house.ntfyServer.replace(/^https?:\/\//, "");
  return (
    <form onChange={() => setSaved(false)} onSubmit={save.onSubmit(async () => {
      await act("PUT", "/me", { ...(newName !== null && { name }), color, ...(avatar !== me.avatar && { avatar }), ntfyTopic: topic, ...pay, ...(newPassword && { newPassword, currentPassword }) });
      setNewName(null);
      setCurrentPassword("");
      setNewPassword("");
      setSaved(true);
    })}>
      <Field label="Your name" hint="You sign in with this too."><input required maxLength={24} autoComplete="username" value={name} onChange={(e) => setNewName(e.target.value)} /></Field>
      <div className="your-photo">
        <Avatar member={{ name: name.trim() || me.name, color, avatar }} />
        <div className="actions">
          <PhotoButton look="text" label={avatar ? "Change photo" : "Add photo"} disabled={photo.busy} onPick={(file) => void photo.run(async () => { setAvatar(toJpeg(square(await openImage(file), 128), 0.85)); setSaved(false); })} />
          {avatar && <button type="button" className="text" onClick={() => { setAvatar(null); setSaved(false); }}>Remove photo</button>}
        </div>
        <small>{avatar === me.avatar ? "Shows on the rota, so housemates can tell turns apart." : "Save your settings to keep this change."}</small>
        <ErrorNote>{photo.error}</ErrorNote>
      </div>
      <ColorPicker value={color} taken={taken} onChange={setColor} />
      <fieldset className="pay">
        <legend>How you get paid</legend>
        <small>Housemates who owe you see these under Money.{house.currency !== "USD" && " Venmo and Zelle only show when the house uses US dollars."}</small>
        <Field label="PayPal.Me name" hint="The part after paypal.me/"><input {...plain} value={pay.paypal} onChange={(e) => setPay({ ...pay, paypal: e.target.value })} /></Field>
        <Field label="Venmo username"><input {...plain} value={pay.venmo} onChange={(e) => setPay({ ...pay, venmo: e.target.value })} /></Field>
        <Field label="Zelle email or US phone"><input {...plain} value={pay.zelle} onChange={(e) => setPay({ ...pay, zelle: e.target.value })} /></Field>
      </fieldset>
      <Field label="Reminders by ntfy" hint={`Enter the topic you follow on ${server} in the ntfy app. Pick one nobody could guess. Leave it empty if you don't use ntfy.`}>
        <input maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} value={topic} onChange={(e) => setTopic(e.target.value)} />
      </Field>
      {house.me.ntfyTopic && (
        <button type="button" className="quiet" disabled={test.busy} onClick={() => test.run(async () => { setTested(false); await act("POST", "/me/test-reminder"); setTested(true); })}>{tested ? "Test sent" : "Send a test"}</button>
      )}
      <ErrorNote>{test.error}</ErrorNote>
      <div className="pair">
        <Field label="New password" hint="Leave empty to keep yours."><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} /></Field>
        {newPassword && <Field label="Current password"><input type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} /></Field>}
      </div>
      <ErrorNote>{save.error}</ErrorNote>
      <button disabled={save.busy}>{saved ? "Saved" : "Save your settings"}</button>
    </form>
  );
}
