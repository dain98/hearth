import { useCallback, useEffect, useState } from "react";
import type { ReceiptFacts } from "../shared/receipt.ts";
import type { VisionModels } from "../shared/types.ts";
import { modelAddress } from "../shared/vision.ts";
import { call, useHouse, useTask } from "./api.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { toJpeg } from "./photo.ts";
import { ErrorNote, Field } from "./ui.tsx";

const SERVICES = [
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "Anthropic", url: "https://api.anthropic.com/v1" },
  { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { name: "Ollama, on your own machine", url: "http://localhost:11434/v1", local: true },
];
const OFF = "off", OTHER = "other";

type Lookup = { access: string; busy: boolean; error: string; found: VisionModels | null };

/** A made-up receipt, so a test shows that the model really can see. */
function sampleReceipt() {
  const canvas = document.createElement("canvas");
  canvas.width = 420;
  canvas.height = 420;
  const c = canvas.getContext("2d")!;
  c.fillStyle = "#fff";
  c.fillRect(0, 0, 420, 420);
  c.fillStyle = "#111";
  c.font = "26px monospace";
  ["CORNER MARKET", "", "Coffee      748", "Bread       325", "", "TOTAL      1073"].forEach((line, i) => c.fillText(line, 40, 70 + i * 52));
  return toJpeg(canvas, 0.9);
}

export function VisionSettings() {
  const { house, act } = useHouse();
  const saved = house.vision;
  const [service, setService] = useState(!saved ? OFF : SERVICES.find((s) => s.url === saved.url)?.url ?? OTHER);
  const [url, setUrl] = useState(saved?.url ?? "");
  const [model, setModel] = useState(saved?.model ?? "");
  const [key, setKey] = useState("");
  const [result, setResult] = useState("");
  const { busy, error, onSubmit, clearError } = useTask();
  const local = SERVICES.find((s) => s.url === service)?.local;
  const keepsKey = !!saved?.hasKey && saved.url === modelAddress(url);
  const access = JSON.stringify({ url, ...((key || !keepsKey) && { key }) });

  const [choosing, setChoosing] = useState(!saved);
  // Kept with the address and key it was for, so an answer that comes late is never shown for another.
  const [lookup, setLookup] = useState<Lookup>({ access: "", busy: false, error: "", found: null });
  const { busy: looking, error: problem, found } = lookup.access === access ? lookup : { busy: false, error: "", found: null };
  const findModels = useCallback(async () => {
    setLookup({ access, busy: true, error: "", found: null });
    const result = await call<VisionModels>("POST", "/house/vision/models", JSON.parse(access)).then((models) => ({ error: "", found: models }), (e: Error) => ({ error: e.message, found: null }));
    setLookup((l) => (l.access === access ? { access, busy: false, ...result } : l));
  }, [access]);
  // Known services are looked up as soon as there's a key. An address someone is still typing waits for the button.
  const known = SERVICES.some((s) => s.url === url);
  const ready = service !== OFF && choosing && known && (local || keepsKey || key.length >= 16);
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => void findModels(), 500);
    return () => clearTimeout(timer);
  }, [ready, findModels]);

  return (
    <form onChange={() => { setResult(""); clearError(); }} onSubmit={onSubmit(async () => {
      setResult("");
      if (service === OFF) {
        await act("DELETE", "/house/vision");
        return setResult("Saved. Receipts are read on each person's own device.");
      }
      await act("PUT", "/house/vision", { ...JSON.parse(access), model });
      setKey("");
      setChoosing(false);
      const facts = await call<ReceiptFacts>("POST", "/receipts/read", { image: sampleReceipt(), sample: true });
      if (facts.amount !== 1073) throw new Error("Saved, but the model misread a simple test receipt. Try one that's made for images.");
      setResult("Saved. It read a test receipt correctly.");
    })}>
      <h2>Receipt scanning</h2>
      <Field label="Read receipts with" hint={service === OFF ? "Free and private. Struggles with crumpled or faded receipts." : local ? "Photos stay on your own machine." : "Receipt photos are sent to this service, which may charge for each one."}>
        <select value={service} onChange={(e) => {
          setService(e.target.value);
          setModel("");
          setKey("");
          setChoosing(true);
          if (e.target.value !== OFF) setUrl(e.target.value === OTHER ? "" : e.target.value);
        }}>
          <option value={OFF}>The built-in reader</option>
          {SERVICES.map((s) => <option key={s.url} value={s.url}>{s.name}</option>)}
          <option value={OTHER}>Another OpenAI-compatible service</option>
        </select>
      </Field>
      {service !== OFF && (
        <>
          {(service === OTHER || local) && (
            <Field label="Address" hint={local ? "If Hearth runs in Docker on the same machine, use host.docker.internal instead of localhost." : "Usually ends in /v1."}>
              <input type="url" required maxLength={300} value={url} onChange={(e) => setUrl(e.target.value)} />
            </Field>
          )}
          <Field label="API key" hint={keepsKey ? "One is saved. Leave this empty to keep it." : local ? "Usually not needed." : "Enter this to see the models you can use. It's never shown again."}>
            <input type="password" autoComplete="off" maxLength={400} required={!keepsKey && !local && service !== OTHER} value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          {!choosing ? (
            <div className="field">
              <span>Model</span>
              <div className="actions"><strong>{model}</strong><button type="button" className="quiet" onClick={() => setChoosing(true)}>Change model</button></div>
            </div>
          ) : found ? <ModelPicker found={found} value={model} onChange={setModel} /> : (
            <>
              {looking ? <p role="status">Finding models…</p> : !known && <button type="button" className="quiet" disabled={!URL.canParse(url)} onClick={() => void findModels()}>Find models</button>}
              <ErrorNote>{problem}</ErrorNote>
              {(problem || !known) && !looking && (
                <Field label="Model" hint="Or type its exact name. It has to accept images.">
                  <input required maxLength={120} autoComplete="off" autoCapitalize="none" spellCheck={false} value={model} onChange={(e) => setModel(e.target.value)} />
                </Field>
              )}
            </>
          )}
        </>
      )}
      <ErrorNote>{error}</ErrorNote>
      {result && <p role="status">{result}</p>}
      <button className="quiet" disabled={busy || (service !== OFF && !model)}>{busy ? "Testing…" : service === OFF ? "Save" : "Save and test"}</button>
    </form>
  );
}
