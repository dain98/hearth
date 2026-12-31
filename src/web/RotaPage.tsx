import { useState } from "react";
import { addDays, dateInWeek } from "../shared/dates.ts";
import { initials } from "../shared/names.ts";
import { describe, type Schedule, type TurnBy } from "../shared/schedule.ts";
import { turnInReturn, type Chore, type House, type Turn } from "../shared/types.ts";
import { useHouse, useTask } from "./api.ts";
import { active, dayMonth, howSoon, memberOf, nameOf, weekday, weekdayDate } from "./format.ts";
import { Rotation } from "./Rotation.tsx";
import { needsStart, ScheduleField, startLimits, Upcoming } from "./ScheduleField.tsx";
import { AddButton, Avatar, Check, Dialog, ErrorNote, everyone, Field, IconButton, MemberSelect, Person, Remove, thread } from "./ui.tsx";

/** How many of your later turns show before asking for the rest. */
const SOON = 2;

const columnName = (house: House, i: number) => (i === 0 ? "This week" : i === 1 ? "Next week" : `From ${dayMonth(dateInWeek(house.week + i, 0))}`);
const dueText = (house: House, t: Turn) => (t.due === house.today ? "Due today" : t.due === addDays(house.today, 1) ? "Due tomorrow" : t.late ? `Was due ${weekday(t.due)}` : `Due ${weekday(t.due)}`);

export function RotaPage() {
  const { house, act } = useHouse();
  const [column, setColumn] = useState(0);
  const [editing, setEditing] = useState<Chore | "new" | null>(null);
  const [opened, setOpened] = useState<{ choreId: number; due: string } | null>(null);
  const [allLater, setAllLater] = useState(false);
  const { busy, error, run } = useTask();

  // My next turn of every chore, soonest first.
  const upcoming = house.chores.flatMap((c) => {
    const turn = [...c.weeks.flat(), ...c.later].find((t) => !t.done && !t.missed && t.memberId === house.me.id);
    return turn ? [{ id: c.id, revision: c.revision, name: c.name, turn }] : [];
  }).sort((a, b) => a.turn.due.localeCompare(b.turn.due));
  const nextMonday = dateInWeek(house.week + 1, 0);
  const mine = upcoming.filter((c) => c.turn.due < nextMonday);
  const later = upcoming.filter((c) => c.turn.due >= nextMonday);
  const headline = !house.chores.length ? "Who does what around here?"
    : !mine.length ? "Nothing left for you this week"
    : mine.length === 1 ? "One chore for you this week"
    : `${mine.length} chores for you this week`;
  const chore = opened && house.chores.find((c) => c.id === opened.choreId);
  const turn = chore && [...chore.weeks.flat(), ...chore.later].find((t) => t.due === opened!.due);

  return (
    <>
      <div className="page-head">
        <h1>{headline}</h1>
        {!house.chores.length && <p>Add the chores you share. Hearth takes turns for you and shows everyone whose week it is.</p>}
        {!house.chores.length && <div className="actions"><button onClick={() => setEditing("new")}>Add chore</button></div>}
        <ErrorNote>{error}</ErrorNote>
      </div>

      {upcoming.length > 0 && (
        <div className="columns even your-turns">
          {mine.length > 0 && (
            <section>
              <h2 className="wide">This week</h2>
              <ul className="rows">
                {mine.map(({ id, revision, name, turn: t }) => (
                  <li key={id} className="row">
                    <span>
                      <button className="name" onClick={() => setOpened({ choreId: id, due: t.due })}>{name}</button>
                      <small>{dueText(house, t)}</small>
                    </span>
                    <button disabled={busy} onClick={() => run(() => act("PUT", `/chores/${id}/turns/${t.due}`, { done: true }, { revision }))} aria-label={`Mark as done: ${name}`}>Done</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {later.length > 0 && (
            <section>
              <h2>Coming up for you</h2>
              <ul className="rows">
                {later.slice(0, allLater ? undefined : SOON).map(({ id, name, turn: t }) => (
                  <li key={id}><button className="row" onClick={() => setOpened({ choreId: id, due: t.due })}><span>{name}</span><small>{dayMonth(t.due)}, {howSoon(house.today, t.due)}</small></button></li>
                ))}
              </ul>
              {later.length > SOON && <button className="text" onClick={() => setAllLater(!allLater)}>{allLater ? "Show fewer" : `Show all ${later.length}`}</button>}
            </section>
          )}
        </div>
      )}

      {house.chores.length > 0 && (
        <>
          <div className="section-head">
            <h2>Chores</h2>
            <div className="week-picker">
              <IconButton icon="back" label="Earlier" disabled={column === 0} onClick={() => setColumn(column - 1)} />
              <strong aria-live="polite">{columnName(house, column)}</strong>
              <IconButton icon="next" label="Later" disabled={column === 3} onClick={() => setColumn(column + 1)} />
            </div>
            <AddButton label="Add chore" onClick={() => setEditing("new")} />
          </div>
          <table className="cloth" data-column={column}>
            <thead><tr><th scope="col">Chore</th>{[0, 1, 2, 3].map((i) => <th key={i} scope="col">{columnName(house, i)}</th>)}</tr></thead>
            <tbody>
              {house.chores.map((c) => (
                <tr key={c.id}>
                  <th scope="row">
                    <button onClick={() => setEditing(c)} aria-label={`Edit ${c.name}`}>{c.name}</button>
                    <small>{describe(c.schedule)}</small>
                    {!c.weeks.flat().length && <small>Next: {nameOf(house, c.next.memberId)}, {dayMonth(c.next.due)}</small>}
                  </th>
                  {c.weeks.map((turns, i) => (
                    <td key={i}>
                      <div className={`turns ${turns.length > 2 ? "many" : turns.length === 2 ? "pair" : ""}`}>
                        {turns.map((t) => <Cell key={t.due} house={house} turn={t} now={i === 0} short={turns.length > 2} onOpen={() => setOpened({ choreId: c.id, due: t.due })} />)}
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      {editing && <ChoreDialog chore={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      {chore && turn && <TurnDialog chore={chore} turn={turn} onClose={() => setOpened(null)} />}
    </>
  );
}

function Cell({ house, turn, now, short, onOpen }: { house: House; turn: Turn; now: boolean; short: boolean; onOpen: () => void }) {
  const member = memberOf(house, turn.memberId);
  const state = turn.done ? "done" : turn.late ? "late" : turn.missed ? "missed" : "";
  const label = `${member.name}, ${weekdayDate(turn.due)}${state && `, ${state}`}`;
  return (
    <button className={`cell ${turn.done ? "done" : turn.missed ? "missed" : now ? "now" : "later"} ${turn.late ? "late" : ""}`} style={thread(member.color)} title={label} aria-label={label} onClick={onOpen}>
      <span className="when">{short ? Number(turn.due.slice(8)) : dayMonth(turn.due)}</span>
      {short
        ? <>{turn.done && <Check />}<Avatar member={member} letters={initials(member.name, active(house).filter((m) => m.id !== member.id).map((m) => m.name))} /></>
        : <span className="who">{turn.done && <Check />}{member.avatar && <Avatar member={member} />}{member.name}{state && <em>{state}</em>}</span>}
    </button>
  );
}

function TurnDialog({ chore, turn, onClose }: { chore: Chore; turn: Turn; onClose: () => void }) {
  const { house, act } = useHouse();
  const [to, setTo] = useState(active(house).find((m) => m.id !== turn.memberId)?.id ?? turn.memberId);
  const { busy, error, run } = useTask();
  const [swap, setSwap] = useState(false);
  const [giving, setGiving] = useState(false);
  const giveBack = to === turn.memberId ? undefined : turnInReturn(chore, turn, to);
  const path = `/chores/${chore.id}/turns/${turn.due}`;
  const [revision] = useState(chore.revision);
  const change = (body: unknown) => run(async () => { await act("PUT", path, body, { revision }); onClose(); });
  return (
    <Dialog title={chore.name} onClose={onClose}>
      <p className="turn"><Person member={memberOf(house, turn.memberId)} you={turn.memberId === house.me.id} />{turn.done ? " finished this one." : `, ${turn.late ? "was due" : "due"} ${weekday(turn.due)} ${dayMonth(turn.due)}`}</p>
      {turn.open && (
        <button disabled={busy} onClick={() => change({ done: !turn.done })}>{turn.done ? "Mark as not done" : "Mark as done"}</button>
      )}
      {!turn.done && active(house).length > 1 && !giving && <button className="text" onClick={() => setGiving(true)}>Give this turn to someone else</button>}
      {giving && (
        <form className="handover" onSubmit={(e) => { e.preventDefault(); void change({ memberId: to, swap: swap && !!giveBack }); }}>
          <MemberSelect label="Give this turn to" value={to} onChange={setTo} />
          {giveBack && (
            <label className="check-row">
              <input type="checkbox" checked={swap} onChange={(e) => setSwap(e.target.checked)} />
              <span>In return, {turn.memberId === house.me.id ? "you take" : `${memberOf(house, turn.memberId).name} takes`} {to === house.me.id ? "your" : `${memberOf(house, to).name}'s`} next turn ({weekdayDate(giveBack.due)})</span>
            </label>
          )}
          <button className="quiet" disabled={busy || to === turn.memberId}>{giveBack && swap ? "Swap turns" : "Give turn"}</button>
          <small>{giveBack && swap ? "Only these two turns change." : "Only this turn changes."} The rest of the rota stays as it is.</small>
        </form>
      )}
      <ErrorNote>{error}</ErrorNote>
    </Dialog>
  );
}

function ChoreDialog({ chore, onClose }: { chore: Chore | null; onClose: () => void }) {
  const { house, act } = useHouse();
  const [name, setName] = useState(chore?.name ?? "");
  const [schedule, setSchedule] = useState<Schedule>(chore?.schedule ?? { kind: "week", every: 1, days: [6] });
  const [turnBy, setTurnBy] = useState<TurnBy>(chore?.turnBy ?? "time");
  const [rotation, setRotation] = useState(chore?.rotation ?? everyone(house));
  const running = chore && (chore.weeks.flat().find((t) => t.late || t.due >= house.today) ?? chore.next).due;
  const [picked, setPicked] = useState<string | null>(null);
  const { busy, error, onSubmit } = useTask();
  // An untouched schedule keeps its place; a changed one starts from today, or the date picked.
  const sameSchedule = !!chore && JSON.stringify(schedule) === JSON.stringify(chore.schedule);
  const startOn = (needsStart(schedule) && picked) || (sameSchedule ? running! : house.today);
  const changed = !sameSchedule || startOn !== running;
  const several = schedule.kind === "week" && schedule.days.length > 1;
  return (
    <Dialog title={chore ? `Edit ${chore.name}` : "Add chore"} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        await act(chore ? "PUT" : "POST", chore ? `/chores/${chore.id}` : "/chores", { name, schedule, turnBy: several ? turnBy : "time", rotation, ...(changed && { startOn }) }, { revision: chore?.revision });
        onClose();
      })}>
        <Field label="Chore"><input required maxLength={40} placeholder="Bathroom" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <ScheduleField value={schedule} onChange={setSchedule} />
        {needsStart(schedule) && <Field label="Starting from"><input type="date" required {...(startOn !== running && startLimits(house.today, house.week))} value={startOn} onChange={(e) => setPicked(e.target.value)} /></Field>}
        <Rotation value={rotation} onChange={setRotation} />
        {several && rotation.length > 1 && (
          <Field label="Switch person">
            <select value={turnBy} onChange={(e) => setTurnBy(e.target.value as TurnBy)}>
              <option value="time">After every turn</option>
              <option value="period">{schedule.every === 1 ? "Every week" : `Every ${schedule.every} weeks`}</option>
            </select>
          </Field>
        )}
        <Upcoming schedule={schedule} turnBy={several ? turnBy : "time"} rotation={rotation} start={startOn} />
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>{chore ? "Save chore" : "Add chore"}</button>
      </form>
      {chore && <Remove label="Delete chore" confirm={`Delete ${chore.name} and its turns for everyone?`} path={`/chores/${chore.id}`} revision={chore.revision} onDone={onClose} />}
    </Dialog>
  );
}
