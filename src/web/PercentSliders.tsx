import { useState, type CSSProperties } from "react";
import { ALL, rebalance, shareOut, type Share } from "../shared/money.ts";
import { useHouse } from "./api.ts";
import { memberOf, money, parseDecimal } from "./format.ts";
import { thread } from "./ui.tsx";

/** One slider each, always adding up to 100%: moving one moves the rest. */
export function PercentSliders({ value, onChange, total }: { value: Share[]; onChange: (v: Share[]) => void; total: number }) {
  const { house } = useHouse();
  const [locked, setLocked] = useState<number[]>([]);
  // Where everyone was before this person's slider moved, so sliding to 100% and back restores the others.
  const [start, setStart] = useState<{ id: number; from: Share[] } | null>(null);
  const [draft, setDraft] = useState<{ id: number; text: string } | null>(null);
  const each = new Map(total > 0 ? shareOut({ percentages: value }, total, 0).map((s) => [s.memberId, s.amount]) : []);

  const move = (id: number, percent: number) => {
    const from = start?.id === id ? start.from : value;
    if (start?.id !== id) setStart({ id, from });
    onChange(rebalance(from, id, percent, locked));
  };
  const lock = (id: number) => {
    setLocked(locked.includes(id) ? locked.filter((l) => l !== id) : [...locked, id]);
    setStart(null);
  };

  return (
    <fieldset className="sliders">
      <legend>Each person's percentage</legend>
      {value.map(({ memberId: id, amount }) => {
        const { name, color } = memberOf(house, id);
        const isLocked = locked.includes(id);
        const room = ALL - value.reduce((t, s) => t + (s.memberId !== id && locked.includes(s.memberId) ? s.amount : 0), 0);
        const stuck = isLocked || value.every((s) => s.memberId === id || locked.includes(s.memberId));
        return (
          <div key={id} style={{ ...thread(color), "--at": `${amount / 100}%` } as CSSProperties}>
            <span>{name}</span>
            <output>{each.has(id) && money(each.get(id)!, house.currency)}</output>
            <input type="range" aria-label={`${name}, slider`} aria-valuetext={`${amount / 100}%`} min={0} max={ALL} step={100} disabled={stuck}
              value={amount} onChange={(e) => move(id, Number(e.target.value))} />
            <label>
              <input inputMode="decimal" autoComplete="off" required pattern="\d{1,3}([.,]\d{1,2})?" title="A percentage like 25 or 33.33" aria-label={`${name}, percent`} disabled={stuck}
                value={draft?.id === id ? draft.text : String(amount / 100)}
                onChange={(e) => {
                  const percent = parseDecimal(e.target.value, 2);
                  // Too much is cut down to what the locks leave, so show that instead of what was typed.
                  setDraft(percent > room ? null : { id, text: e.target.value });
                  if (!Number.isNaN(percent)) move(id, percent);
                }}
                onBlur={(e) => e.target.validity.valid && setDraft(null)} />%
            </label>
            <button type="button" className={isLocked ? undefined : "quiet"} aria-pressed={isLocked} aria-label={`Lock ${name}`} onClick={() => lock(id)}>Lock</button>
          </div>
        );
      })}
    </fieldset>
  );
}
