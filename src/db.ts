import Dexie, { type Table } from 'dexie';
import { TRASH_DAYS } from './config';

/** A note as stored on this device (IndexedDB). */
export interface Note {
  id: string;
  body: string;
  color: string | null;
  pinned: boolean;
  deleted: boolean;
  deleted_at: string | null;
  /** Set by this device on every edit. The later one wins a conflict. */
  client_updated_at: string;
  /** The server's timestamp for the version we last saw (null if never uploaded). */
  server_updated_at: string | null;
  /** server_updated_at of the server version our local edits are based on. Used to spot conflicts. */
  base_server_updated_at: string | null;
  created_at: string;
  /** 1 = changed here and not yet uploaded. (A number so IndexedDB can index it.) */
  dirty: 0 | 1;
}

interface Meta {
  key: string;
  value: string;
}

class NotesDB extends Dexie {
  notes!: Table<Note, string>;
  meta!: Table<Meta, string>;
  constructor() {
    super('pocket-notes');
    this.version(1).stores({ notes: 'id, dirty, client_updated_at', meta: 'key' });
  }
}

export const db = new NotesDB();

/** Fires whenever the user changes a note on this device, so sync can be scheduled. */
export const localChanges = new EventTarget();
const changed = () => localChanges.dispatchEvent(new Event('change'));

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

export async function getMeta(key: string): Promise<string | undefined> {
  return (await db.meta.get(key))?.value;
}
export async function setMeta(key: string, value: string) {
  await db.meta.put({ key, value });
}

/** First non-empty line, used as the note's title. */
export function titleOf(body: string): string {
  const line = body.split('\n').find((l) => l.trim());
  return line ? line.trim() : '';
}

/** Title line and everything after it (leading blank lines removed). */
export function splitNote(body: string): { title: string; rest: string } {
  const lines = body.split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return { title: '', rest: '' };
  return { title: lines[i].trim(), rest: lines.slice(i + 1).join('\n').replace(/^\s*\n/, '') };
}

export function previewOf(body: string): string {
  const { rest } = splitNote(body);
  const line = rest.split('\n').find((l) => l.trim());
  return line ? line.trim() : '';
}

/** Build a new note object (not saved yet). */
export function makeNote(init: Partial<Note> = {}): Note {
  const t = nowIso();
  return {
    id: newId(),
    body: '',
    color: null,
    pinned: false,
    deleted: false,
    deleted_at: null,
    client_updated_at: t,
    server_updated_at: null,
    base_server_updated_at: null,
    created_at: t,
    // A brand-new empty note is not uploaded until something is typed in it.
    dirty: 0,
    ...init,
  };
}

/**
 * Create a note. The IndexedDB write is started right away (writes run in the order they are started),
 * so the caller can open the note and accept typing without waiting.
 */
export function createNote(init: Partial<Note> = {}): { note: Note; saved: Promise<unknown> } {
  const note = makeNote(init);
  const saved = db.notes.put(note).then(() => note.dirty && changed());
  return { note, saved };
}

/** Save a change made by the user: marks the note for upload. */
export async function updateNote(id: string, patch: Partial<Pick<Note, 'body' | 'color' | 'pinned' | 'deleted' | 'deleted_at'>>) {
  await db.notes.update(id, { ...patch, client_updated_at: nowIso(), dirty: 1 });
  changed();
}

export const softDelete = (id: string) => updateNote(id, { deleted: true, deleted_at: nowIso() });
export const restoreNote = (id: string) => updateNote(id, { deleted: false, deleted_at: null });

/** Delete notes for good, here and (at the next sync) on the server. */
export async function purgeNotes(ids: string[]) {
  if (!ids.length) return;
  await db.transaction('rw', db.notes, db.meta, async () => {
    const notes = await db.notes.bulkGet(ids);
    const onServer = notes.filter((n): n is Note => !!n && n.server_updated_at !== null).map((n) => n.id);
    const queue: string[] = JSON.parse((await getMeta('pending_purge')) ?? '[]');
    await setMeta('pending_purge', JSON.stringify([...new Set([...queue, ...onServer])]));
    await db.notes.bulkDelete(ids);
  });
  changed();
}

/** Empty notes left in the trash for more than TRASH_DAYS days. */
export async function purgeOldTrash() {
  const cutoff = Date.now() - TRASH_DAYS * 86_400_000;
  const old = await db.notes.filter((n) => n.deleted && !!n.deleted_at && Date.parse(n.deleted_at) < cutoff).toArray();
  await purgeNotes(old.map((n) => n.id));
}

export async function clearLocalData() {
  await db.transaction('rw', db.notes, db.meta, async () => {
    await db.notes.clear();
    await db.meta.clear();
  });
}
