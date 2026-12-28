import { useState } from "react";
import type { VisionModels } from "../shared/types.ts";

export function ModelPicker({ found, value, onChange }: { found: VisionModels; value: string; onChange: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = found.models.filter((m) => words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)));
  return (
    <fieldset className="models">
      <legend>Model</legend>
      {found.models.length > 8 && <input type="search" aria-label="Search models" placeholder={`Search ${found.models.length} models`} value={search} onChange={(e) => setSearch(e.target.value)} />}
      <div className="model-list">
        {shown.map((m) => (
          <label key={m.id}>
            <input type="radio" name="model" required checked={m.id === value} onChange={() => onChange(m.id)} />
            <span>{m.name}{m.name !== m.id && <small>{m.id}</small>}</span>
          </label>
        ))}
        {!shown.length && <p>{found.models.length ? "No model matches that." : "None of this service's models can read images."}</p>}
      </div>
      <small>{found.sure ? "Only models that can read images are listed." : "This service doesn't say which models can read images. The test will tell you."}</small>
    </fieldset>
  );
}
