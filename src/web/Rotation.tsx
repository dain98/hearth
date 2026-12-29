import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { useHouse } from "./api.ts";
import { active, memberOf, nameOf } from "./format.ts";
import { Person } from "./ui.tsx";

const ROW = 56;
const REVEAL = 96;
type Drag = { id: number; axis: "x" | "y" | null; x: number; y: number; dx: number; dy: number; opened: boolean };

/** Housemates in turn order. Drag up or down to reorder; slide right to uncover Delete. */
export function Rotation({ value, onChange }: { value: number[]; onChange: (ids: number[]) => void }) {
  const { house } = useHouse();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [spoken, setSpoken] = useState("");
  const list = useRef<HTMLOListElement>(null);

  const from = drag ? value.indexOf(drag.id) : -1;
  const to = drag?.axis === "y" ? Math.min(value.length - 1, Math.max(0, from + Math.round(drag.dy / ROW))) : from;

  /** Applies a change, then glides every row from where it was on screen to where it now belongs. */
  const settle = (change: () => void, dropped?: number) => {
    const rows = () => [...list.current!.children] as HTMLElement[];
    const before = new Map(rows().map((row) => [row.dataset.id, row.getBoundingClientRect().top]));
    flushSync(change);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const row of rows()) {
      for (const a of row.getAnimations()) a.cancel();
      const was = before.get(row.dataset.id);
      const shift = was === undefined ? 0 : was - row.getBoundingClientRect().top;
      if (!shift) continue;
      const zIndex = row.dataset.id === String(dropped) ? 1 : 0;
      row.animate([{ transform: `translateY(${shift}px)`, zIndex }, { transform: "none", zIndex }], { duration: 180, easing: "ease-out" });
    }
  };
  const move = (id: number, index: number) => {
    const next = value.filter((x) => x !== id);
    next.splice(index, 0, id);
    onChange(next);
    setSpoken(`${nameOf(house, id)}: position ${index + 1} of ${value.length}`);
  };
  const remove = (id: number) => {
    if (value.length === 1) return;
    const index = value.indexOf(id);
    settle(() => {
      onChange(value.filter((x) => x !== id));
      setOpen(null);
    });
    setSpoken(`${nameOf(house, id)} deleted from the rotation`);
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>(".slide")[Math.min(index, value.length - 2)]?.focus());
  };

  const down = (id: number) => (e: PointerEvent<HTMLElement>) => {
    if (e.button) return;
    // Touch scrolls the dialog unless it starts on the grip, so vertical drags begin there.
    const grip = (e.target as Element).closest(".grip");
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id, axis: grip && e.pointerType !== "mouse" ? "y" : null, x: e.clientX, y: e.clientY, dx: 0, dy: 0, opened: open === id });
    if (open !== id) setOpen(null);
  };
  const track = (e: PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const axis = drag.axis ?? (Math.hypot(dx, dy) < 6 ? null : Math.abs(dx) > Math.abs(dy) ? "x" : "y");
    setDrag({ ...drag, dx, dy, axis });
  };
  const up = () => {
    if (!drag) return;
    if (drag.axis === "y") {
      settle(() => {
        if (to !== from) move(drag.id, to);
        setOpen(null);
        setDrag(null);
      }, drag.id);
      return;
    }
    if (drag.axis === "x") setOpen((drag.opened ? REVEAL : 0) + drag.dx > REVEAL / 2 && value.length > 1 ? drag.id : null);
    else if (drag.opened) setOpen(null);
    setDrag(null);
  };
  const keys = (id: number, index: number) => (e: KeyboardEvent) => {
    if (e.key === "ArrowUp" && index > 0) settle(() => move(id, index - 1), id);
    else if (e.key === "ArrowDown" && index < value.length - 1) settle(() => move(id, index + 1), id);
    else if (e.key === "ArrowRight" && value.length > 1) setOpen(id);
    else if (e.key === "ArrowLeft") setOpen(null);
    else if (e.key === "Delete" || e.key === "Backspace") remove(id);
    else return;
    e.preventDefault();
  };

  const offset = (id: number, i: number) => {
    if (drag?.axis === "y") {
      if (id === drag.id) return `translateY(${Math.min((value.length - 1 - from) * ROW, Math.max(-from * ROW, drag.dy))}px)`;
      if (i > from && i <= to) return `translateY(${-ROW}px)`;
      if (i < from && i >= to) return `translateY(${ROW}px)`;
    }
    return undefined;
  };
  const slide = (id: number) => {
    const rest = open === id ? REVEAL : 0;
    if (drag?.id !== id || drag.axis !== "x") return rest;
    const limit = value.length > 1 ? REVEAL : 0;
    const x = (drag.opened ? REVEAL : 0) + drag.dx;
    return Math.max(0, x > limit ? limit + (x - limit) / 5 : x);
  };

  const out = active(house).filter((m) => !value.includes(m.id));
  return (
    <fieldset className="rotation">
      <legend>People</legend>
      <small id="rotation-help">{value.length > 1 ? "Drag to change who goes next. Slide someone right to delete them." : "One person does this every time."}</small>
      <ol ref={list} className={drag?.axis === "y" ? "sorting" : ""}>
        {value.map((id, i) => (
          <li key={id} data-id={id} style={{ transform: offset(id, i) }} className={drag?.id === id ? (drag.axis === "y" ? "lifted" : "held") : ""}>
            <button type="button" className="delete" tabIndex={open === id ? 0 : -1} aria-hidden={open !== id} onClick={() => remove(id)} aria-label={`Delete ${nameOf(house, id)}`}>Delete</button>
            {/* A draggable row needs focus and keys of its own; there is no element for that. */}
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
            <div className="slide" tabIndex={0} role="group" aria-roledescription="Reorderable housemate"
              aria-label={`${nameOf(house, id)}, position ${i + 1} of ${value.length}. Up and down arrows reorder, Delete removes.`}
              style={{ transform: `translateX(${slide(id)}px)` }}
              onPointerDown={down(id)} onPointerMove={track} onPointerUp={up} onPointerCancel={() => settle(() => setDrag(null), id)} onKeyDown={keys(id, i)}>
              <Person member={memberOf(house, id)} you={id === house.me.id} />
              {i === 0 && value.length > 1 && <small>next up</small>}
              <svg className="grip" viewBox="0 0 20 20" aria-hidden="true"><path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="2" /></svg>
            </div>
          </li>
        ))}
      </ol>
      {out.length > 0 && (
        <div className="actions">{out.map((m) => <button key={m.id} type="button" className="quiet" onClick={() => onChange([...value, m.id])}>Add {m.id === house.me.id ? "yourself" : m.name}</button>)}</div>
      )}
      <p className="spoken" aria-live="polite">{spoken}</p>
    </fieldset>
  );
}
