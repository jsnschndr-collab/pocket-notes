/**
 * Two simulated devices ("phone" and "pc"), each with its own IndexedDB, syncing through an
 * in-memory stand-in for the Supabase `notes` table. Checks the sync and conflict rules in the handoff.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Dexie from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

type Row = Record<string, any>;
const server = { rows: new Map<string, Row>(), clock: Date.parse('2026-12-10T12:00:00Z'), down: false };

// Same text format Postgres returns: 2026-12-10T12:00:01.000000+00:00
const serverTs = () => {
  server.clock += 1000;
  return new Date(server.clock).toISOString().replace('Z', '000+00:00');
};

class Query {
  private op: 'select' | 'upsert' | 'delete' = 'select';
  private filters: ((r: Row) => boolean)[] = [];
  private orders: string[] = [];
  private rng: [number, number] | null = null;
  private payload: Row[] = [];
  select() {
    return this;
  }
  gt(col: string, v: string) {
    this.filters.push((r) => Date.parse(r[col]) > Date.parse(v));
    return this;
  }
  in(col: string, vals: string[]) {
    this.filters.push((r) => vals.includes(r[col]));
    return this;
  }
  order(col: string) {
    this.orders.push(col);
    return this;
  }
  range(a: number, b: number) {
    this.rng = [a, b];
    return this;
  }
  upsert(rows: Row[]) {
    this.op = 'upsert';
    this.payload = rows;
    return this;
  }
  delete() {
    this.op = 'delete';
    return this;
  }
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
    return Promise.resolve(this.exec()).then(res, rej);
  }
  private exec() {
    if (server.down) return { data: null, error: { message: 'TypeError: Failed to fetch' } };
    if (this.op === 'upsert') {
      const data = this.payload.map((r) => {
        const row = { ...(server.rows.get(r.id) ?? { created_at: r.created_at }), ...r, server_updated_at: serverTs() };
        server.rows.set(r.id, row);
        return { id: row.id, server_updated_at: row.server_updated_at, client_updated_at: row.client_updated_at };
      });
      return { data, error: null };
    }
    const rows = [...server.rows.values()].filter((r) => this.filters.every((f) => f(r)));
    if (this.op === 'delete') {
      rows.forEach((r) => server.rows.delete(r.id));
      return { data: null, error: null };
    }
    rows.sort((a, b) => {
      for (const o of this.orders) if (a[o] !== b[o]) return a[o] < b[o] ? -1 : 1;
      return 0;
    });
    const out = this.rng ? rows.slice(this.rng[0], this.rng[1] + 1) : rows;
    return { data: out.map((r) => ({ ...r })), error: null };
  }
}

const fakeSupabase = {
  auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null }) },
  from: () => new Query(),
};

async function device() {
  vi.resetModules();
  // Each device gets its own IndexedDB.
  (Dexie as any).dependencies.indexedDB = new IDBFactory();
  (Dexie as any).dependencies.IDBKeyRange = IDBKeyRange;
  vi.doMock('../src/supabase', () => ({ supabase: fakeSupabase }));
  const dbm = await import('../src/db');
  const sync = await import('../src/sync');
  const notes = async () => (await dbm.db.notes.toArray()).sort((a, b) => a.body.localeCompare(b.body));
  const live = async () => (await notes()).filter((n) => !n.deleted);
  return { ...dbm, ...sync, notes, live };
}

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** Write a note on a device the way the editor does. */
async function write(d: Awaited<ReturnType<typeof device>>, body: string, id?: string) {
  if (!id) {
    const { note, saved } = d.createNote();
    await saved;
    id = note.id;
  }
  await d.updateNote(id, { body });
  await tick();
  return id;
}

beforeEach(() => {
  server.rows.clear();
  server.down = false;
  Object.defineProperty(globalThis.navigator, 'onLine', { configurable: true, get: () => true });
});

describe('sync between two devices', () => {
  it('a note made offline on the phone appears on the PC after the phone reconnects', async () => {
    const phone = await device();
    const pc = await device();
    await write(phone, 'Shopping\nmilk, eggs');
    expect(server.rows.size).toBe(0); // phone is offline: nothing uploaded yet
    expect(await pc.live()).toHaveLength(0); // separate devices
    await phone.syncNow();
    await pc.syncNow();
    const onPc = await pc.live();
    expect(onPc.map((n) => n.body)).toEqual(['Shopping\nmilk, eggs']);
    expect((await phone.notes())[0].dirty).toBe(0);
  });

  it('an empty new note is never uploaded', async () => {
    const phone = await device();
    const { saved } = phone.createNote();
    await saved;
    await phone.syncNow();
    expect(server.rows.size).toBe(0);
  });

  it('pin and colour changes sync', async () => {
    const phone = await device();
    const pc = await device();
    const id = await write(phone, 'Pin me');
    await phone.syncNow();
    await pc.syncNow();
    await pc.updateNote(id, { pinned: true, color: 'coral' });
    await pc.syncNow();
    await phone.syncNow();
    const n = (await phone.db.notes.get(id))!;
    expect(n.pinned).toBe(true);
    expect(n.color).toBe('coral');
  });

  it('conflict: newer edit wins and the older text is kept as "Conflicted copy" (newer device syncs last)', async () => {
    const phone = await device();
    const pc = await device();
    const id = await write(phone, 'Trip plan\nday 1');
    await phone.syncNow();
    await pc.syncNow();

    // Both offline, both edit the same note. PC edits later.
    await write(phone, 'Trip plan\nday 1 - phone edit', id);
    await tick(20);
    await write(pc, 'Trip plan\nday 1 - PC edit', id);

    await phone.syncNow(); // phone reconnects first
    await pc.syncNow(); // PC reconnects: conflict detected here
    await phone.syncNow();

    for (const d of [phone, pc]) {
      const bodies = (await d.live()).map((n) => n.body);
      expect(bodies).toEqual(['Conflicted copy: Trip plan\nday 1 - phone edit', 'Trip plan\nday 1 - PC edit']);
    }
    expect([...server.rows.values()].filter((r) => !r.deleted)).toHaveLength(2);
  });

  it('conflict: newer edit wins when the newer device syncs first', async () => {
    const phone = await device();
    const pc = await device();
    const id = await write(phone, 'Budget\n100');
    await phone.syncNow();
    await pc.syncNow();

    await write(pc, 'Budget\n200 (PC, older)', id);
    await tick(20);
    await write(phone, 'Budget\n300 (phone, newer)', id);

    await phone.syncNow(); // newer edit uploaded first
    await pc.syncNow(); // older local edit loses
    await phone.syncNow();

    for (const d of [phone, pc]) {
      const bodies = (await d.live()).map((n) => n.body);
      expect(bodies).toEqual(['Budget\n300 (phone, newer)', 'Conflicted copy: Budget\n200 (PC, older)']);
    }
  });

  it('a deleted note disappears on both devices and can be restored from the trash', async () => {
    const phone = await device();
    const pc = await device();
    const id = await write(phone, 'Old note');
    await phone.syncNow();
    await pc.syncNow();

    await phone.softDelete(id);
    await phone.syncNow();
    await pc.syncNow();
    expect(await pc.live()).toHaveLength(0);
    expect((await pc.db.notes.get(id))!.deleted).toBe(true); // in the PC's trash

    await pc.restoreNote(id);
    await pc.syncNow();
    await phone.syncNow();
    expect((await phone.live()).map((n) => n.body)).toEqual(['Old note']);
  });

  it('delete forever removes the note from the server and the other device', async () => {
    const phone = await device();
    const pc = await device();
    const id = await write(phone, 'Secret');
    await phone.syncNow();
    await pc.syncNow();

    await phone.softDelete(id);
    await phone.purgeNotes([id]);
    await phone.syncNow({ full: true });
    expect(server.rows.has(id)).toBe(false);

    await pc.syncNow({ full: true });
    expect(await pc.db.notes.get(id)).toBeUndefined();
  });

  it('notes in the trash for more than 30 days are deleted for good', async () => {
    const phone = await device();
    const id = await write(phone, 'Ancient');
    await phone.softDelete(id);
    await phone.syncNow();
    await phone.db.notes.update(id, { deleted_at: new Date(Date.now() - 31 * 86_400_000).toISOString() });
    await phone.syncNow({ full: true });
    expect(await phone.db.notes.get(id)).toBeUndefined();
    expect(server.rows.has(id)).toBe(false);
  });

  it('when the server cannot be reached, notes stay saved and unsynced, then sync later', async () => {
    const phone = await device();
    const pc = await device();
    const statuses: string[] = [];
    phone.onStatus((s) => statuses.push(s));
    server.down = true;
    await write(phone, 'Written during an outage');
    await phone.syncNow();
    expect(statuses.at(-1)).toBe('offline');
    expect((await phone.notes())[0].dirty).toBe(1);

    server.down = false;
    await phone.syncNow();
    expect(statuses.at(-1)).toBe('synced');
    await pc.syncNow();
    expect((await pc.live()).map((n) => n.body)).toEqual(['Written during an outage']);
  });

  it('a note edited on one device updates on the other without making conflicted copies', async () => {
    const phone = await device();
    const pc = await device();
    const id = await write(phone, 'v1');
    await phone.syncNow();
    await pc.syncNow();
    for (let i = 2; i <= 4; i++) {
      await write(i % 2 ? phone : pc, `v${i}`, id);
      await (i % 2 ? phone : pc).syncNow();
      await (i % 2 ? pc : phone).syncNow();
    }
    expect((await phone.live()).map((n) => n.body)).toEqual(['v4']);
    expect((await pc.live()).map((n) => n.body)).toEqual(['v4']);
    expect(server.rows.size).toBe(1);
  });
});
