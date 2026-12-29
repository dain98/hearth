import { useState } from "react";
import type { Note } from "../shared/types.ts";
import { useHouse, useTask } from "./api.ts";
import { dayMonth, memberOf } from "./format.ts";
import { Dialog, ErrorNote, Field, Remove } from "./ui.tsx";

/** Splitting on this puts the links at the odd positions. Punctuation after a link isn't part of it. */
const link = /(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]'])/i;

export function NotesPage() {
  const { house } = useHouse();
  const [editing, setEditing] = useState<Note | "new" | null>(null);
  const any = house.notes.length > 0;
  return (
    <>
      <div className="page-head">
        <h1>{any ? "Notes" : "What should everyone know?"}</h1>
        {!any && <p>Keep things the house looks up here, like the Wi-Fi password or the landlord's number. Every housemate can read and edit them.</p>}
        <div className="actions"><button className={any ? "quiet" : ""} onClick={() => setEditing("new")}>Add note</button></div>
      </div>
      <ul className="notes">
        {house.notes.map((n) => (
          <li key={n.id}>
            <div className="section-head">
              <h2>{n.title}</h2>
              <button className="quiet" aria-label={`Edit ${n.title}`} onClick={() => setEditing(n)}>Edit</button>
            </div>
            {n.body && <p className="note-body">{n.body.split(link).map((part, i) => (i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part))}</p>}
            <small>Edited by {n.editedBy === house.me.id ? "you" : memberOf(house, n.editedBy).name}, {dayMonth(n.editedOn)}</small>
          </li>
        ))}
      </ul>
      {editing && <NoteDialog note={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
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
        <Field label="Title"><input required maxLength={80} placeholder="Wi-Fi" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Note"><textarea rows={8} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        <ErrorNote>{error}</ErrorNote>
        <button disabled={busy}>{note ? "Save note" : "Add note"}</button>
      </form>
      {note && <Remove label="Delete note" confirm={`Delete ${note.title} for everyone?`} path={`/notes/${note.id}`} onDone={onClose} />}
    </Dialog>
  );
}
