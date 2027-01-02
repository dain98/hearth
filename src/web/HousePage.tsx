import { useEffect, useState } from "react";
import { notificationDefaults, type NotificationPreferences } from "../shared/notifications.ts";
import type { Member } from "../shared/types.ts";
import { ApiError, useHouse, useTask, type MemberRequest } from "./api.ts";
import { active, memberOf } from "./format.ts";
import { ColorPicker } from "./ColorPicker.tsx";
import { openImage, square, toJpeg } from "./photo.ts";
import { isOn, turnOff, turnOn, whyNot } from "./push.ts";
import { forget } from "./saved.ts";
import { VisionSettings } from "./VisionSettings.tsx";
import { Avatar, CopyField, CurrencySelect, Dialog, ErrorNote, Field, Icon, Person, PhotoButton, Remove } from "./ui.tsx";

export function HousePage() {
  const { house, request } = useHouse();
  const me = memberOf(house, house.me.id);
  const [link, setLink] = useState<{ url: string; about: string } | null>(null);
  const [picked, setPicked] = useState<Member | null>(null);
  const [setting, setSetting] = useState<keyof typeof SETTINGS | null>(null);
  const { busy, error, run } = useTask();
  const leaving = useTask();
  const makeLink = (path: string, about: string) => run(async () => {
    const r = await request<{ path: string }>("POST", path);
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
            {(Object.keys(SETTINGS) as (keyof typeof SETTINGS)[]).filter((s) => s === "you" || s === "notifications" || me.isHost).map((s) => (
              <li key={s}><button className="row" onClick={() => setSetting(s)}><span>{SETTINGS[s].title}</span><Icon name="next" /></button></li>
            ))}
          </ul>
          <DeviceReminders />
          <button className="text" disabled={leaving.busy} onClick={() => leaving.run(() => signOut(request))}>Sign out</button>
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

async function signOut(request: MemberRequest) {
  // Only the server can end a sign-in, and that ends its reminders too.
  await request("POST", "/logout").catch((e) => {
    if (e instanceof ApiError && e.status !== 0) throw e;
    throw new Error("Hearth can't be reached, so you're still signed in. Try again when you're connected.");
  });
  history.replaceState(null, "", "/");
  forget();
}

function DeviceReminders() {
  const { house, request } = useHouse();
  const [on, setOn] = useState<boolean | null>(null);
  const { busy, error, run } = useTask();
  const problem = whyNot();
  useEffect(() => { void isOn(request).then(setOn, () => setOn(false)); }, [request]);
  if (problem) return <small>{problem}</small>;
  const change = (to: boolean) => run(async () => {
    if (!to) { await turnOff(request); return setOn(false); }
    await turnOn(request);
    setOn(true);
    await request("POST", "/push/test");
  });
  return (
    <div className="device">
      <label className="switch"><span>Remind me on this device</span><input type="checkbox" role="switch" checked={!!on} aria-checked={!!on} disabled={on === null || busy} onChange={(e) => change(e.target.checked)} /></label>
      {on && <small>Choose what to receive under Notifications.{house.me.ntfyTopic && " You also get these through ntfy, so you may want only one of them."}</small>}
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

const SETTINGS = {
  you: { title: "You and how you get paid", form: <YourSettings /> },
  notifications: { title: "Notifications", form: <NotificationSettings /> },
  house: { title: "House settings", form: <HouseSettings /> },
  scanning: { title: "Receipt scanning", form: <VisionSettings /> },
};

function NotificationSettings() {
  const { house, act, fromCache } = useHouse();
  const current = house.me.notifications ?? notificationDefaults;
  const [edits, setEdits] = useState<Partial<NotificationPreferences>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, onSubmit, clearError } = useTask();
  const unavailable = fromCache || !house.me.notifications;
  const canSave = !unavailable && !busy && Object.keys(edits).length > 0;

  function choice(key: keyof NotificationPreferences, label: string) {
    return (
      <label>
        <input type="checkbox" checked={edits[key] ?? current[key]} onChange={(e) => {
          const next = { ...edits, [key]: e.target.checked };
          if (next[key] === current[key]) delete next[key];
          setEdits(next);
          setSaved(false);
          clearError();
        }} />
        {label}
      </label>
    );
  }

  return (
    <form className="notifications" onSubmit={onSubmit(async () => {
      if (!canSave) return;
      await act("PUT", "/me/notifications", edits);
      setEdits({});
      setSaved(true);
    })}>
      <small>
        These choices apply to you across all your devices. To receive alerts, turn on “Remind me on this device” or set up ntfy under “You and how you get paid”.
      </small>
      {unavailable && <p role="status">
        {fromCache ? "Connect to Hearth to change your notifications." : "Update your Hearth server to change notifications."}
        {!house.me.notifications && " Showing the defaults."}
      </p>}
      <fieldset className="checks" disabled={unavailable || busy}>
        <legend>Daily reminder</legend>
        <small>Once a day at {String(house.reminderHour).padStart(2, "0")}:00 ({house.timezone})</small>
        {choice("dueToday", "My chores due today")}
        {choice("overdue", "My overdue chores")}
        {choice("lowSupplies", "Supplies running low")}
      </fieldset>
      <fieldset className="checks" disabled={unavailable || busy}>
        <legend>Activity alerts</legend>
        <small>Sent as things happen, never for your own actions.</small>
        {choice("handovers", "My turns are reassigned or swapped")}
        {choice("completions", "A housemate completes or reopens a turn")}
        {choice("supplies", "A housemate marks supplies out or restocks them")}
        {choice("notes", "Household notes are added, edited or deleted")}
      </fieldset>
      <fieldset className="checks" disabled={unavailable || busy}>
        <legend>Money alerts</legend>
        <small>Only for activity involving you. Your own actions stay quiet.</small>
        {choice("expenses", "New expenses")}
        {choice("bills", "Monthly bills posted")}
        {choice("payments", "Payments recorded")}
        {choice("changes", "Edits, deletions or undos for expenses and payments, including note changes")}
      </fieldset>
      <ErrorNote>{error}</ErrorNote>
      <button disabled={!canSave}>{saved ? "Saved" : "Save notifications"}</button>
    </form>
  );
}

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
  const { house, act, fromCache } = useHouse();
  const me = memberOf(house, house.me.id);
  // Unedited fields follow refreshes. Never send them back from an older tab or an offline copy.
  const current = {
    name: me.name, color: me.color, avatar: me.avatar, ntfyTopic: house.me.ntfyTopic ?? "",
    paypal: me.paypal ?? "", venmo: me.venmo ?? "", zelle: me.zelle ?? "",
  };
  const [edits, setEdits] = useState<Partial<typeof current>>({});
  const { name, color, avatar, ntfyTopic, paypal, venmo, zelle } = { ...current, ...edits };
  function edit<K extends keyof typeof current>(field: K, value: typeof current[K]) {
    setEdits((previous) => {
      const next = { ...previous, [field]: value };
      if (value === current[field]) delete next[field];
      return next;
    });
    setSaved(false);
  }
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
      await act("PUT", "/me", { ...edits, ...(newPassword && { newPassword, currentPassword }) });
      setEdits({});
      setCurrentPassword("");
      setNewPassword("");
      setSaved(true);
    })}>
      <Field label="Your name" hint="You sign in with this too."><input required maxLength={24} autoComplete="username" value={name} onChange={(e) => edit("name", e.target.value)} /></Field>
      <div className="your-photo">
        <Avatar member={{ name: name.trim() || me.name, color, avatar }} />
        <div className="actions">
          <PhotoButton look="text" label={avatar ? "Change photo" : "Add photo"} disabled={photo.busy || save.busy} onPick={(file) => void photo.run(async () => edit("avatar", toJpeg(square(await openImage(file), 128), 0.85)))} />
          {avatar && <button type="button" className="text" disabled={photo.busy || save.busy} onClick={() => edit("avatar", null)}>Remove photo</button>}
        </div>
        <small>{avatar === me.avatar ? "Shows on the rota, so housemates can tell turns apart." : "Save your settings to keep this change."}</small>
        <ErrorNote>{photo.error}</ErrorNote>
      </div>
      <ColorPicker value={color} taken={taken} onChange={(v) => edit("color", v)} />
      {fromCache && <small>Connect to see or change your payment details and ntfy topic.</small>}
      <fieldset className="pay" disabled={fromCache}>
        <legend>How you get paid</legend>
        <small>Only you and housemates who currently owe you money can see these details. Under Money, you can see how to pay the people you owe.{house.currency !== "USD" && " Venmo and Zelle only show when the house uses US dollars."}</small>
        <Field label="PayPal.Me name" hint="The part after paypal.me/"><input {...plain} value={paypal} onChange={(e) => edit("paypal", e.target.value)} /></Field>
        <Field label="Venmo username"><input {...plain} value={venmo} onChange={(e) => edit("venmo", e.target.value)} /></Field>
        <Field label="Zelle email or US phone"><input {...plain} value={zelle} onChange={(e) => edit("zelle", e.target.value)} /></Field>
      </fieldset>
      <Field label="Reminders by ntfy" hint={fromCache ? undefined : `Enter the topic you follow on ${server} in the ntfy app. Pick one nobody could guess. Leave it empty if you don't use ntfy.`}>
        <input disabled={fromCache} maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} value={ntfyTopic} onChange={(e) => edit("ntfyTopic", e.target.value)} />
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
      <button disabled={save.busy || photo.busy}>{saved ? "Saved" : "Save your settings"}</button>
    </form>
  );
}
