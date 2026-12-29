import { PALETTE, tooAlike, tooDark } from "../shared/colors.ts";
import { thread } from "./ui.tsx";

export const firstFree = (taken: string[]) => PALETTE.find((c) => !taken.some((t) => tooAlike(t, c.hex)))?.hex ?? PALETTE[0]!.hex;

export function ColorPicker({ value, taken, onChange }: { value: string; taken: string[]; onChange: (hex: string) => void }) {
  const isTaken = (hex: string) => taken.some((t) => tooAlike(t, hex));
  const own = !PALETTE.some((c) => c.hex === value);
  const problem = isTaken(value) ? "That's too close to a housemate's colour." : tooDark(value) ? "That's too dark to see on the cloth. Try a lighter one." : "";
  return (
    <fieldset className="colors">
      <legend>Your colour</legend>
      {PALETTE.map((c) => {
        const gone = isTaken(c.hex);
        return (
          <label key={c.hex} title={gone ? `${c.name} is taken` : c.name} className={gone ? "gone" : ""}>
            <input type="radio" name="color" aria-label={gone ? `${c.name}, taken` : c.name} disabled={gone} checked={c.hex === value} onChange={() => onChange(c.hex)} />
            <span className="swatch" style={thread(c.hex)} />
          </label>
        );
      })}
      <label className={`mix ${own ? "chosen" : ""}`} style={thread(value)}>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
        <span>Mix your own</span>
      </label>
      {problem ? <p role="alert">{problem}</p> : taken.length > 0 && <small>Crossed-out colours are too close to a housemate's.</small>}
    </fieldset>
  );
}
