/**
 * Sync between this device (IndexedDB) and Supabase.
 *
 * 1. Pull: fetch rows changed on the server since the last pull and merge them in.
 *    If a note was changed both here (not yet uploaded) and on the server, the version with the
 *    later client_updated_at wins, and the losing text is kept as a "Conflicted copy: ..." note.
 * 2. Push: upload every note changed here (dirty), then mark it clean.
 * 3. Delete for good anything queued in "pending_purge" (emptied trash).
 * 4. Now and then, remove local copies of notes that were deleted for good on the other device.
 */
import { supabase } from './supabase';
import { db, type Note, getMeta, setMeta, nowIso, newId, localChanges, purgeOldTrash } from './db';
import { POLL_MS } from './config';

export type SyncStatus = 'synced' | 'syncing' | 'offline' | 'signin';
type Listener = (s: SyncStatus, detail?: string) => void;

interface ServerNote {
  id: string;
  body: string;
  color: string | null;
  pinned: boolean;
  deleted: boolean;
  deleted_at: string | null;
  client_updated_at: string;
  server_updated_at: string;
  created_at: string;
}

const COLS = 'id,body,color,pinned,deleted,deleted_at,client_updated_at,server_updated_at,created_at';
const PAGE = 1000;
const t = (s: string | null | undefined) => (s ? Date.parse(s) : 0);

let status: SyncStatus = navigator.onLine ? 'syncing' : 'offline';
const listeners = new Set<Listener>();
export function onStatus(fn: Listener) {
  listeners.add(fn);
  fn(status);
}
function setStatus(s: SyncStatus, detail?: string) {
  status = s;
  listeners.forEach((f) => f(s, detail));
}

let running = false;
let again = false;
let lastFullCheck = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export function scheduleSync(delay = 2000) {
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), delay);
}

export async function syncNow(opts: { full?: boolean } = {}): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  if (!navigator.onLine) {
    setStatus('offline');
    return;
  }
  running = true;
  try {
    const { data, error } = await supabase.auth.getSession();
    const session = data.session;
    if (error || !session) {
      setStatus(error ? 'offline' : 'signin');
      return;
    }
    setStatus('syncing');
    await pull();
    await push(session.user.id);
    await processPurges();
    if (opts.full || Date.now() - lastFullCheck > 5 * 60_000) {
      await purgeOldTrash();
      await processPurges();
      await removeNotesDeletedElsewhere();
      lastFullCheck = Date.now();
    }
    const dirty = await db.notes.where('dirty').equals(1).count();
    if (dirty) again = true;
    setStatus(dirty ? 'syncing' : 'synced');
  } catch (e) {
    console.warn('Sync failed', e);
    setStatus('offline', 'Could not reach the server. Your notes are saved on this device and will sync later.');
  } finally {
    running = false;
    if (again) {
      again = false;
      scheduleSync(1000);
    }
  }
}

function fromServer(row: ServerNote): Note {
  return {
    id: row.id,
    body: row.body,
    color: row.color ?? null,
    pinned: row.pinned,
    deleted: row.deleted,
    deleted_at: row.deleted_at,
    client_updated_at: row.client_updated_at,
    server_updated_at: row.server_updated_at,
    base_server_updated_at: row.server_updated_at,
    created_at: row.created_at,
    dirty: 0,
  };
}

const sameContent = (a: Note, b: ServerNote) =>
  a.body === b.body && (a.color ?? null) === (b.color ?? null) && a.pinned === b.pinned && a.deleted === b.deleted;

/** Keep text that lost a conflict as its own note, so nothing disappears silently. */
async function addConflictCopy(body: string, color: string | null) {
  const lines = body.split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return;
  lines[i] = `Conflicted copy: ${lines[i].trim()}`;
  const ts = nowIso();
  await db.notes.put({
    id: newId(),
    body: lines.join('\n'),
    color,
    pinned: false,
    deleted: false,
    deleted_at: null,
    client_updated_at: ts,
    server_updated_at: null,
    base_server_updated_at: null,
    created_at: ts,
    dirty: 1,
  });
}

async function merge(row: ServerNote, purgeQueue: Set<string>) {
  await db.transaction('rw', db.notes, async () => {
    const local = await db.notes.get(row.id);
    if (!local) {
      if (!purgeQueue.has(row.id)) await db.notes.put(fromServer(row));
      return;
    }
    if (!local.dirty) {
      if (local.server_updated_at !== row.server_updated_at) await db.notes.put(fromServer(row));
      return;
    }
    // Changed here and not yet uploaded.
    if (local.base_server_updated_at === row.server_updated_at) return; // server unchanged: our upload will win
    if (sameContent(local, row)) {
      await db.notes.put(fromServer(row));
      return;
    }
    // Real conflict: both sides changed. Later edit wins; keep the loser's text.
    if (t(row.client_updated_at) > t(local.client_updated_at)) {
      await db.notes.put(fromServer(row));
      if (!local.deleted && local.body !== row.body) await addConflictCopy(local.body, local.color);
    } else {
      await db.notes.update(local.id, { base_server_updated_at: row.server_updated_at, server_updated_at: row.server_updated_at });
      if (!row.deleted && local.body !== row.body) await addConflictCopy(row.body, row.color ?? null);
    }
  });
}

async function pull() {
  const cursor = (await getMeta('last_pulled_at')) ?? '1970-01-01T00:00:00Z';
  // Look back 10 s past the cursor in case a slow write committed with an earlier timestamp. Merging is idempotent.
  const since = new Date(t(cursor) - 10_000).toISOString();
  const purgeQueue = new Set<string>(JSON.parse((await getMeta('pending_purge')) ?? '[]'));
  let maxSeen = cursor;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('notes')
      .select(COLS)
      .gt('server_updated_at', since)
      .order('server_updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as ServerNote[];
    for (const row of rows) {
      await merge(row, purgeQueue);
      if (t(row.server_updated_at) > t(maxSeen)) maxSeen = row.server_updated_at;
    }
    if (rows.length < PAGE) break;
  }
  await setMeta('last_pulled_at', maxSeen);
}

async function push(userId: string) {
  const dirty = await db.notes.where('dirty').equals(1).toArray();
  for (let i = 0; i < dirty.length; i += 200) {
    const chunk = dirty.slice(i, i + 200);
    const rows = chunk.map((n) => ({
      id: n.id,
      user_id: userId,
      body: n.body,
      color: n.color,
      pinned: n.pinned,
      deleted: n.deleted,
      deleted_at: n.deleted_at,
      client_updated_at: n.client_updated_at,
      created_at: n.created_at,
    }));
    const { data, error } = await supabase
      .from('notes')
      .upsert(rows, { onConflict: 'id' })
      .select('id,server_updated_at,client_updated_at');
    if (error) throw error;
    await db.transaction('rw', db.notes, async () => {
      for (const r of (data ?? []) as Pick<ServerNote, 'id' | 'server_updated_at' | 'client_updated_at'>[]) {
        const local = await db.notes.get(r.id);
        if (!local) continue;
        const unchangedSinceSend = t(local.client_updated_at) === t(r.client_updated_at);
        await db.notes.update(r.id, {
          server_updated_at: r.server_updated_at,
          base_server_updated_at: r.server_updated_at,
          ...(unchangedSinceSend ? { dirty: 0 as const } : {}),
        });
      }
    });
  }
}

async function processPurges() {
  const ids: string[] = JSON.parse((await getMeta('pending_purge')) ?? '[]');
  if (!ids.length) return;
  const { error } = await supabase.from('notes').delete().in('id', ids);
  if (error) throw error;
  await db.transaction('rw', db.meta, async () => {
    const now: string[] = JSON.parse((await getMeta('pending_purge')) ?? '[]');
    await setMeta('pending_purge', JSON.stringify(now.filter((id) => !ids.includes(id))));
  });
}

/** Notes deleted for good on another device no longer exist on the server: drop our clean copies too. */
async function removeNotesDeletedElsewhere() {
  const serverIds = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('notes').select('id').order('id').range(from, from + PAGE - 1);
    if (error) throw error;
    (data ?? []).forEach((r: { id: string }) => serverIds.add(r.id));
    if (!data || data.length < PAGE) break;
  }
  const gone = await db.notes.filter((n) => !n.dirty && n.server_updated_at !== null && !serverIds.has(n.id)).primaryKeys();
  if (gone.length) await db.notes.bulkDelete(gone);
}

export async function countUnsynced() {
  return db.notes.where('dirty').equals(1).count();
}

let started = false;
export function startSyncLoop() {
  if (started) {
    void syncNow({ full: true });
    return;
  }
  started = true;
  window.addEventListener('online', () => void syncNow({ full: true }));
  window.addEventListener('offline', () => setStatus('offline'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void syncNow({ full: true });
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') void syncNow();
  }, POLL_MS);
  localChanges.addEventListener('change', () => {
    if (status !== 'signin') setStatus(navigator.onLine ? 'syncing' : 'offline');
    scheduleSync(2000);
  });
  void syncNow({ full: true });
}
