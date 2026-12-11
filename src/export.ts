import { zipSync, strToU8, type Zippable } from 'fflate';
import { db, titleOf } from './db';
import { downloadBlob, safeFileName } from './print';

/** Download every note (not the trash) as a .zip of plain .txt files. Returns how many notes were saved. */
export async function exportAll(): Promise<number> {
  const notes = (await db.notes.filter((n) => !n.deleted && !!n.body.trim()).toArray()).sort((a, b) =>
    a.client_updated_at < b.client_updated_at ? 1 : -1,
  );
  const files: Zippable = {};
  const used = new Set<string>();
  for (const n of notes) {
    const base = safeFileName(titleOf(n.body), 'Untitled note');
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`;
    used.add(name.toLowerCase());
    files[`${name}.txt`] = [strToU8(n.body.replace(/\r?\n/g, '\r\n')), { mtime: new Date(n.client_updated_at) }];
  }
  const zip = zipSync(files, { level: 6 });
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  downloadBlob(new Blob([zip as BlobPart], { type: 'application/zip' }), `Pocket Notes ${stamp}.zip`);
  return notes.length;
}
