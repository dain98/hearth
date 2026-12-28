import { useState } from "react";
import { addDays, dateInWeek, WEEKDAYS } from "../shared/dates.ts";
import { dayName, describe, LAST_DAY, NTH, slots, startFrom, type Schedule, type TurnBy } from "../shared/schedule.ts";
import { useHouse } from "./api.ts";
import { nameOf, weekdayDate } from "./format.ts";
import { Field } from "./ui.tsx";

const presets = (weekday: number): Schedule[] => [
  { kind: "week", every: 1, days: [0, 1, 2, 3, 4, 5, 6] },
  { kind: "week", every: 1, days: [0, 1, 2, 3, 4] },
  { kind: "week", every: 1, days: [weekday] },
  { kind: "week", every: 2, days: [weekday] },
  { kind: "day", every: 1, day: 1 },
  { kind: "day", every: 1, day: LAST_DAY },
  { kind: "nth", every: 1, nth: 1, weekday },
];

export function ScheduleField({ value, onChange }: { value: Schedule; onChange: (s: Schedule) => void }) {
  const [custom, setCustom] = useState(false);
  const weekday = value.kind === "nth" ? value.weekday : value.kind === "week" && value.days.length === 1 ? value.days[0]! : 6;
  const key = JSON.stringify(value);
  const options = presets(weekday);
  if (!options.some((o) => JSON.stringify(o) === key)) options.unshift(value);

  const toggleDay = (d: number) => {
    if (value.kind !== "week") return;
    // From a single day, tapping another moves the chore. Custom always adds and removes.
    if (!custom && value.days.length === 1) return onChange({ ...value, days: [d] });
    const days = value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d].sort();
    if (days.length) onChange({ ...value, days });
  };

  return (
    <>
      <Field label="How often">
        <select value={custom ? "custom" : key} onChange={(e) => {
          setCustom(e.target.value === "custom");
          if (e.target.value !== "custom") onChange(JSON.parse(e.target.value) as Schedule);
        }}>
          {options.map((o) => <option key={JSON.stringify(o)} value={JSON.stringify(o)}>{describe(o)}</option>)}
          <option value="custom">Custom…</option>
        </select>
      </Field>
      {custom && (
        <div className="repeat">
          <span>Every</span>
          <input type="number" min={1} max={52} required aria-label="Repeat every" value={value.every || ""} onChange={(e) => onChange({ ...value, every: Math.min(52, Math.max(0, Math.floor(Number(e.target.value)))) })} />
          <select aria-label="Weeks or months" value={value.kind === "week" ? "week" : "month"}
            onChange={(e) => onChange(e.target.value === "week" ? { kind: "week", every: value.every, days: [weekday] } : { kind: "day", every: value.every, day: 1 })}>
            <option value="week">{value.every === 1 ? "week" : "weeks"}</option>
            <option value="month">{value.every === 1 ? "month" : "months"}</option>
          </select>
          {value.kind !== "week" && (
            <>
              <span>on the</span>
              <select aria-label="Which one" value={value.kind === "day" ? "day" : value.nth}
                onChange={(e) => onChange(e.target.value === "day" ? { kind: "day", every: value.every, day: 1 } : { kind: "nth", every: value.every, nth: Number(e.target.value), weekday })}>
                <option value="day">date</option>
                {NTH.map(([n, name]) => <option key={n} value={n}>{name}</option>)}
              </select>
              {value.kind === "day" ? (
                <select aria-label="Date" value={value.day} onChange={(e) => onChange({ ...value, day: Number(e.target.value) })}>
                  {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{dayName(i + 1)}</option>)}
                </select>
              ) : (
                <select aria-label="Weekday" value={value.weekday} onChange={(e) => onChange({ ...value, weekday: Number(e.target.value) })}>
                  {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                </select>
              )}
            </>
          )}
        </div>
      )}
      {value.kind === "week" && (custom || value.days.length < 7) && (
        <div className="days" role="group" aria-label="Days">
          {WEEKDAYS.map((d, i) => (
            <button key={d} type="button" aria-label={d} aria-pressed={value.days.includes(i)} onClick={() => toggleDay(i)}>{d.slice(0, 2)}</button>
          ))}
        </div>
      )}
    </>
  );
}

/** The next few turns, worked out by the same rules the rota uses. */
export function Upcoming({ schedule, turnBy, rotation, start }: { schedule: Schedule; turnBy: TurnBy; rotation: number[]; start: string }) {
  const { house } = useHouse();
  if (!schedule.every || !rotation.length || !/^2\d{3}-\d\d-\d\d$/.test(start)) return null;
  const from = startFrom(schedule, start);
  const turns = [];
  for (const slot of slots(schedule, turnBy, from, from)) {
    turns.push(slot);
    if (turns.length === 4) break;
  }
  return (
    <div className="upcoming" aria-live="polite">
      <strong>{describe(schedule)}</strong>
      <ol>{turns.map((t) => <li key={t.date}><span>{weekdayDate(t.date)}</span> {nameOf(house, rotation[t.index % rotation.length]!)}</li>)}</ol>
    </div>
  );
}

/** For anything rarer than weekly, someone has to say which week or month comes first. */
export const needsStart = (s: Schedule) => s.every > 1;
export const startLimits = (today: string, week: number) => ({ min: dateInWeek(week, 0), max: addDays(today, 730) });
