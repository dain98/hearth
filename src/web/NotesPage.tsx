import { useEffect, useRef, useState } from "react";
import { splitLinks } from "../shared/links.ts";
import type { Note } from "../shared/types.ts";
import { useHouse, useTask } from "./api.ts";
import { dayMonth, memberOf } from "./format.ts";
import { AddButton, Dialog, ErrorNote, Field, IconButton, Remove } from "./ui.tsx";

export function NotesPage() {
  const { house } = useHouse();
  const [editing, setEditing] = useState<Note | "new" | null>(null);
  const any = house.notes.length > 0;
  return (
    <>
      <div className="page-head">
        <h1>{any ? "Notes" : "What should everyone know?"}</h1>
        {!any && <p>Keep things the house looks up here, like the Wi-Fi password or the landlord's number. Every housemate can read and edit them.</p>}
        <div className="actions">{any ? <AddButton label="Add note" onClick={() => setEditing("new")} /> : <button onClick={() => setEditing("new")}>Add note</button>}</div>
      </div>
      <ul className="notes">
        {house.notes.map((n) => (
          <li key={n.id}>
            <div className="section-head">
              <h2>{n.title}</h2>
              <IconButton icon="edit" label={`Edit ${n.title}`} onClick={() => setEditing(n)} />
            </div>
            {n.body && <NoteBody note={n} />}
            <small>Edited by {n.editedBy === house.me.id ? "you" : memberOf(house, n.editedBy).name}, {dayMonth(n.editedOn)}</small>
          </li>
        ))}
      </ul>
      {editing && <NoteDialog note={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/** On a phone, long notes start cut short so that the next one is in reach. */
function NoteBody({ note }: { note: Note }) {
  const text = useRef<HTMLParagraphElement>(null);
  const [long, setLong] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const p = text.current!;
    const measure = new ResizeObserver(() => { if (p.classList.contains("cut")) setLong(p.scrollHeight > p.clientHeight + 1); });
    measure.observe(p);
    return () => measure.disconnect();
  }, [note.body]);
  return (
    <>
      <p ref={text} className={`note-body ${all ? "" : "cut"}`}>{splitLinks(note.body).map((part, i) => (i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part))}</p>
      {long && <button className="text" aria-label={`${all ? "Show less" : "Show all"} of ${note.title}`} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
    </>
  );
}

function NoteDialog({ note, onClose }: { note: Note | null; onClose: () => void }) {
  const { act } = useHouse();
  const [title, setTitle] = useState(note?.title ?? "");
  const [body, setBody] = useState(note?.body ?? "");
  const { busy, error, onSubmit } = useTask();
  return (
    <Dialog title={note ? "Edit note" : "Add note"} onClose={onClose}>
      <form onSubmit={onSubmit(async () => {
        await (note ? act("PUT", `/notes/${note.id}`, { title, body, revision: note.revision }) : act("POST", "/notes", { title, body }));
        onClose();
      })}>
        <Field label="Title"><input required readOnly={busy} maxLength={80} placeholder="Wi-Fi" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Note"><textarea readOnly={busy} rows={8} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>{note ? "Save note" : "Add note"}</button>
      </form>
      {note && <Remove label="Delete note" confirm={`Delete ${note.title} for everyone?`} path={`/notes/${note.id}/${note.revision}`} onDone={onClose} />}
    </Dialog>
  );
}
