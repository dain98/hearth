import "./style.css";
import { StrictMode, useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { createRoot } from "react-dom/client";
import type { House, Session } from "../shared/types.ts";
import { ApiError, call, HouseContext, type Change } from "./api.ts";
import { active } from "./format.ts";
import { HousePage } from "./HousePage.tsx";
import { Join, Login, Setup } from "./Entry.tsx";
import { MoneyPage } from "./MoneyPage.tsx";
import { NotesPage } from "./NotesPage.tsx";
import { RotaPage } from "./RotaPage.tsx";
import { forget, save, saved, signOuts, watchSession } from "./saved.ts";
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
  const generation = useSyncExternalStore(watchSession, signOuts);
  const [entered, setEntered] = useState<number | null>(null);
  const enter = () => {
    history.pushState(null, "", "/");
    scrollTo(0, 0);
    forget();
    setEntered(signOuts());
  };
  // Discard forms, photos and outstanding requests along with the previous sign-in.
  return <Home key={generation} generation={generation} justEntered={entered === generation} enter={enter} />;
}

function Home({ generation, justEntered, enter }: { generation: number; justEntered: boolean; enter: () => void }) {
  const [path, setPath] = useState(location.pathname);
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<{ house: House; fromCache: boolean } | null>(null);
  const house = view?.house;
  const member = house?.me.id;
  const [offline, setOffline] = useState("");
  const replies = useRef({ issued: 0, applied: 0, live: null as House | null });

  const go = useCallback((to: string) => {
    history.pushState(null, "", to);
    setPath(to);
    scrollTo(0, 0);
  }, []);

  const currentSession = useCallback(() => signOuts() === generation, [generation]);

  const show = useCallback((h: House, order: number) => {
    if (!currentSession()) return;
    const { live, applied } = replies.current;
    // An earlier request can finish a write after a later refresh. Prefer the committed version.
    if (order < applied && (!live || h.me.id !== live.me.id || h.version <= live.version)) return;
    if (live && h.me.id !== live.me.id) return forget();
    if (live && h.version < live.version) return;
    replies.current.applied = Math.max(applied, order);
    setOffline("");
    if (h === live) return;
    replies.current.live = h;
    setView({ house: h, fromCache: false });
    save(h, generation);
  }, [currentSession, generation]);

  const signedOut = useCallback((order: number, s: Session = { needsSetup: false, needsCode: false, signedIn: false }) => {
    if (!currentSession() || order < replies.current.issued) return;
    replies.current.applied = order;
    if (replies.current.live || saved()) return forget();
    setView(null);
    setSession(s);
    setOffline("");
  }, [currentSession]);

  const load = useCallback(async () => {
    const order = ++replies.current.issued;
    const match = replies.current.live;
    const useSaved = (why: string) => {
      if (!currentSession() || order < replies.current.applied) return;
      setOffline(why);
      if (replies.current.live) return;
      const last = saved();
      if (!last) return;
      setView({ house: last, fromCache: true });
      setSession({ needsSetup: false, needsCode: false, signedIn: true });
    };
    const slow = setTimeout(() => useSaved("Hearth is taking a while to answer."), 3000);
    try {
      if (!match) {
        const s = await call<Session>("GET", "/session");
        if (!currentSession() || order < replies.current.applied) return;
        if (!s.signedIn) return signedOut(order, s);
        setSession(s);
      }
      // A stripped offline copy must be filled back in, even at the very same version.
      show(await call<House>("GET", "/house", undefined, { match: match ?? undefined }), order);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) signedOut(order);
      else useSaved((e as Error).message);
    } finally {
      clearTimeout(slow);
    }
  }, [currentSession, show, signedOut]);

  const request = useCallback(async <T,>(method: string, to: string, body?: unknown, options?: Change, apply?: (data: T, order: number) => void) => {
    const order = ++replies.current.issued;
    if (!currentSession()) throw new Error("You're no longer signed in as this housemate.");
    try {
      const result = await call<T>(method, to, body, { ...options, member });
      if (!currentSession()) throw new Error("You're no longer signed in as this housemate.");
      apply?.(result, order);
      return result;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) signedOut(order);
      // A conflict means someone else changed this first, so show what it looks like now.
      if (currentSession() && e instanceof ApiError && e.status === 409) void load();
      throw e;
    }
  }, [currentSession, member, load, signedOut]);

  const act = useCallback(async (method: string, to: string, body?: unknown, options?: Change) => {
    await request<House>(method, to, body, options, show);
  }, [request, show]);

  useEffect(() => {
    void load();
    const refresh = () => document.visibilityState === "visible" && void load();
    const back = () => setPath(location.pathname);
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    addEventListener("online", refresh);
    addEventListener("popstate", back);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      removeEventListener("online", refresh);
      removeEventListener("popstate", back);
    };
  }, [load]);

  const current = pages.find((p) => p.path === path) ?? pages[0]!;
  useEffect(() => { document.title = house ? `${current.name} · Hearth` : "Hearth"; }, [house, current]);

  if (path.startsWith("/join/")) return <Join key={path} token={path.slice("/join/".length)} onDone={enter} />;
  if (!session || (session.signedIn && !house)) return offline ? <main className="alone"><h1>{offline}</h1><button onClick={load}>Try again</button></main> : null;
  if (session.needsSetup) return <Setup needsCode={session.needsCode} onDone={enter} />;
  if (!view || !house) return <Login onDone={enter} cookiesBlocked={justEntered} />;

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
    <HouseContext key={house.me.id} value={{ house, act, request, fromCache: view.fromCache }}>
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
