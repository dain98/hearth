import "./style.css";
import { StrictMode, useCallback, useEffect, useState, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import type { House, Session } from "../shared/types.ts";
import { ApiError, call, HouseContext } from "./api.ts";
import { active } from "./format.ts";
import { HousePage } from "./HousePage.tsx";
import { Join, Login, Setup } from "./Entry.tsx";
import { MoneyPage } from "./MoneyPage.tsx";
import { NotesPage } from "./NotesPage.tsx";
import { isOn } from "./push.ts";
import { RotaPage } from "./RotaPage.tsx";
import { save, saved } from "./saved.ts";
import { SuppliesPage } from "./SuppliesPage.tsx";
import { thread } from "./ui.tsx";

const pages = [
  { path: "/", name: "Rota", Page: RotaPage },
  { path: "/money", name: "Money", Page: MoneyPage },
  { path: "/supplies", name: "Supplies", Page: SuppliesPage },
  { path: "/notes", name: "Notes", Page: NotesPage },
  { path: "/house", name: "House", Page: HousePage },
];

function App() {
  const [path, setPath] = useState(location.pathname);
  const [session, setSession] = useState<Session | null>(null);
  const [house, setHouse] = useState<House | null>(null);
  const [offline, setOffline] = useState("");

  const go = useCallback((to: string) => {
    history.pushState(null, "", to);
    setPath(to);
    scrollTo(0, 0);
  }, []);

  const signedOut = useCallback((e: unknown) => {
    if (!(e instanceof ApiError) || e.status !== 401) return false;
    setHouse(null);
    save(null);
    setSession({ needsSetup: false, needsCode: false, signedIn: false });
    return true;
  }, []);

  const load = useCallback(async () => {
    const useSaved = (why: string) => {
      setOffline(why);
      const last = saved();
      if (!last) return;
      setHouse((h) => h ?? last);
      setSession((s) => s ?? { needsSetup: false, needsCode: false, signedIn: true });
    };
    const slow = setTimeout(() => useSaved("Hearth is taking a while to answer."), 3000);
    try {
      const s = await call<Session>("GET", "/session");
      const h = s.signedIn ? await call<House>("GET", "/house") : null;
      setHouse(h);
      save(h);
      setSession(s);
      setOffline("");
    } catch (e) {
      if (!signedOut(e)) useSaved((e as Error).message);
    } finally {
      clearTimeout(slow);
    }
  }, [signedOut]);

  const act = useCallback(async (method: string, to: string, body?: unknown) => {
    try {
      const h = await call<House>(method, to, body);
      setHouse(h);
      save(h);
    } catch (e) {
      // A conflict means someone else changed this first, so show what it looks like now.
      if (!signedOut(e) && e instanceof ApiError && e.status === 409) void load();
      throw e;
    }
  }, [signedOut, load]);

  useEffect(() => {
    void load();
    const refresh = () => document.visibilityState === "visible" && void load();
    const back = () => setPath(location.pathname);
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    addEventListener("popstate", back);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      removeEventListener("popstate", back);
    };
  }, [load]);

  const signedIn = !!house;
  useEffect(() => { if (signedIn) void isOn().catch(() => {}); }, [signedIn]);

  const entered = () => { go("/"); void load(); };
  const current = pages.find((p) => p.path === path) ?? pages[0]!;
  useEffect(() => { document.title = house ? `${current.name} · Hearth` : "Hearth"; }, [house, current]);

  if (path.startsWith("/join/")) return <Join token={path.slice("/join/".length)} onDone={entered} />;
  if (!session) return offline ? <main className="alone"><h1>{offline}</h1><button onClick={load}>Try again</button></main> : null;
  if (session.needsSetup) return <Setup needsCode={session.needsCode} onDone={entered} />;
  if (!house) return <Login onDone={entered} />;

  const link = (to: string) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    go(to);
  };
  const waiting: Record<string, string | false> = {
    "/money": house.transfers.some((t) => t.from === house.me.id) && "you owe money",
    "/supplies": house.supplies.some((s) => s.needed) && "something to buy",
  };
  return (
    <HouseContext value={{ house, act }}>
      <div className="selvedge" aria-hidden="true">{active(house).map((m) => <i key={m.id} style={thread(m.color)} />)}</div>
      <header className="top">
        <a className="house-name" href="/" onClick={link("/")}>{house.name}</a>
        <nav aria-label="Main">
          {pages.map((p) => <a key={p.path} href={p.path} onClick={link(p.path)} aria-current={p === current ? "page" : undefined}>{p.name}{waiting[p.path] && <><i className="dot" /><span className="spoken">, {waiting[p.path]}</span></>}</a>)}
        </nav>
      </header>
      {offline && <p className="offline" role="status">{offline} You're seeing the last version that loaded.</p>}
      <main><current.Page /></main>
    </HouseContext>
  );
}

// In development it would keep serving old files.
if (import.meta.env.PROD && "serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => {});
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
