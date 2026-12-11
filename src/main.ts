import '@fontsource-variable/nunito';
import './style.css';
import { liveQuery } from 'dexie';
import { registerSW } from 'virtual:pwa-register';
import { db, type Note, createNote, updateNote, softDelete, restoreNote, purgeNotes, titleOf, previewOf, clearLocalData, purgeOldTrash } from './db';
import { supabase } from './supabase';
import { syncNow, startSyncLoop, onStatus, countUnsynced, type SyncStatus } from './sync';
import { printNote, shareNotePdf } from './print';
import { exportAll } from './export';
import { icon, logo } from './icons';
import { COLORS, colorById } from './colors';
import { TRASH_DAYS } from './config';

/* ---------- helpers ---------- */

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const USER_KEY = 'pn-user';
type LocalUser = { id: string; email: string };
const getUser = (): LocalUser | null => {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
};
const setUser = (u: LocalUser | null) => (u ? localStorage.setItem(USER_KEY, JSON.stringify(u)) : localStorage.removeItem(USER_KEY));

const phoneMQ = matchMedia('(max-width: 899px)');
const isPhone = () => phoneMQ.matches;

function fmtShort(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}
const fmtLong = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/* ---------- state ---------- */

const state = {
  notes: [] as Note[],
  selectedId: null as string | null,
  query: '',
  colorFilter: null as string | null,
  view: 'notes' as 'notes' | 'trash',
  phonePane: 'list' as 'list' | 'editor',
  pushedHistory: false,
};
/** Last body this device wrote for the open note, to tell our own saves apart from changes made elsewhere. */
let lastLocalBody: string | null = null;

const app = $('#app');

/* ---------- toast & dialogs ---------- */

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string, action?: { label: string; fn: () => void }, ms = 5000) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) $('button', el).onclick = () => {
    action.fn();
    el.classList.remove('show');
  };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function confirmDialog(o: { title: string; text: string; ok: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog';
    dlg.innerHTML = `<h2>${esc(o.title)}</h2><p>${esc(o.text)}</p>
      <div class="dialog-actions"><button type="button" class="btn-ghost" data-v="0">Cancel</button>
      <button type="button" class="${o.danger ? 'btn-danger' : 'btn-primary'}" data-v="1">${esc(o.ok)}</button></div>`;
    document.body.appendChild(dlg);
    const done = (v: boolean) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    dlg.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (b) done(b.dataset.v === '1');
      else if (e.target === dlg) done(false);
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(false);
    });
    dlg.showModal();
  });
}

/* ---------- sign in ---------- */

function friendlyAuthError(err: { message?: string; code?: string; status?: number } | null): string {
  const m = (err?.message || '').toLowerCase();
  const c = err?.code || '';
  if (!navigator.onLine || m.includes('fetch') || m.includes('network')) return "Couldn't connect. Check the internet connection and try again.";
  if (c === 'invalid_credentials' || m.includes('invalid login')) return "That email and password don't match. Check them and try again.";
  if (c === 'signup_disabled' || m.includes('signups not allowed')) return 'New accounts are turned off. Ask the person who set up Pocket Notes for you.';
  if (c === 'user_already_exists' || m.includes('already registered')) return 'That email already has an account. Choose "Sign in" instead.';
  if (c === 'weak_password' || m.includes('password')) return 'Please choose a longer password (at least 8 characters).';
  if (c === 'email_not_confirmed') return 'Please confirm your email first: check your inbox for a link.';
  if (c === 'over_email_send_rate_limit' || err?.status === 429) return 'Too many tries. Please wait a few minutes and try again.';
  return err?.message || 'Something went wrong. Please try again.';
}

function showAuth(opts: { reauth?: boolean } = {}) {
  const user = getUser();
  let mode: 'signin' | 'signup' = 'signin';
  const deco = COLORS.map((c, i) => `<span class="sticky s${i + 1}" style="--c:${c.hex}"></span>`).join('');
  app.innerHTML = `
  <div class="auth">
    <div class="auth-deco" aria-hidden="true">${deco}</div>
    <form class="auth-card" id="auth-form" novalidate>
      <div class="auth-logo">${logo(72)}</div>
      <h1>Pocket Notes</h1>
      <p class="tagline">${opts.reauth ? 'Sign in again so your notes can sync. Your notes on this device are safe.' : 'Your notes on your phone and your computer. Even with no internet.'}</p>
      ${opts.reauth ? '' : `<div class="seg" role="tablist" aria-label="Sign in or create account">
        <button type="button" role="tab" data-mode="signin" class="on" aria-selected="true">Sign in</button>
        <button type="button" role="tab" data-mode="signup" aria-selected="false">Create account</button>
      </div>`}
      <label class="field"><span>Email</span>
        <input id="auth-email" type="email" autocomplete="email" inputmode="email" required value="${esc(user?.email ?? '')}"></label>
      <label class="field"><span>Password</span>
        <span class="pw"><input id="auth-pass" type="password" autocomplete="current-password" required minlength="8">
        <button type="button" class="pw-toggle" aria-label="Show password">${icon('eye')}</button></span></label>
      <p class="hint" id="auth-hint" hidden>Use at least 8 characters. Write it down somewhere safe.</p>
      <p class="error" id="auth-error" role="alert"></p>
      <button class="btn-primary big" id="auth-submit" type="submit">Sign in</button>
      ${opts.reauth ? '<button class="btn-link" id="auth-later" type="button">Not now, back to my notes</button>' : '<p class="fine">You only need to sign in once on each device.</p>'}
    </form>
  </div>`;

  const form = $<HTMLFormElement>('#auth-form');
  const email = $<HTMLInputElement>('#auth-email');
  const pass = $<HTMLInputElement>('#auth-pass');
  const submit = $<HTMLButtonElement>('#auth-submit');
  const errEl = $('#auth-error');

  form.querySelectorAll<HTMLButtonElement>('.seg button').forEach((b) =>
    b.addEventListener('click', () => {
      mode = b.dataset.mode as typeof mode;
      form.querySelectorAll('.seg button').forEach((x) => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-selected', String(x === b));
      });
      submit.textContent = mode === 'signin' ? 'Sign in' : 'Create my account';
      $('#auth-hint').hidden = mode === 'signin';
      pass.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
      errEl.textContent = '';
    }),
  );
  $('.pw-toggle', form).addEventListener('click', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    const show = pass.type === 'password';
    pass.type = show ? 'text' : 'password';
    b.innerHTML = icon(show ? 'eyeOff' : 'eye');
    b.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  $('#auth-later')?.addEventListener('click', () => showShell());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    const em = email.value.trim();
    const pw = pass.value;
    if (!em || !em.includes('@')) return void (errEl.textContent = 'Please enter your email address.');
    if (mode === 'signup' && pw.length < 8) return void (errEl.textContent = 'Please choose a password with at least 8 characters.');
    if (!pw) return void (errEl.textContent = 'Please enter your password.');
    if (!navigator.onLine) return void (errEl.textContent = 'Connect to the internet to sign in. After that, Pocket Notes works offline.');
    submit.disabled = true;
    submit.textContent = mode === 'signin' ? 'Signing in…' : 'Creating account…';
    try {
      const res =
        mode === 'signin'
          ? await supabase.auth.signInWithPassword({ email: em, password: pw })
          : await supabase.auth.signUp({ email: em, password: pw, options: { emailRedirectTo: location.origin + import.meta.env.BASE_URL } });
      if (res.error) throw res.error;
      if (!res.data.session || !res.data.user) {
        errEl.textContent = '';
        $('.tagline').textContent = 'Almost done! Check your email for a link to confirm your account, then come back and sign in.';
        return;
      }
      await onSignedIn({ id: res.data.user.id, email: res.data.user.email ?? em });
    } catch (err) {
      errEl.textContent = friendlyAuthError(err as never);
    } finally {
      submit.disabled = false;
      submit.textContent = mode === 'signin' ? 'Sign in' : 'Create my account';
    }
  });
  (user ? pass : email).focus();
}

let signingIn = false;

async function onSignedIn(u: LocalUser) {
  if (signingIn) return;
  signingIn = true;
  try {
  const prev = getUser();
  if (prev && prev.id !== u.id) await clearLocalData(); // a different person: never mix notes
  setUser(u);
  showShell();
  startSyncLoop();
  } finally {
    signingIn = false;
  }
}

async function signOut() {
  if (navigator.onLine) await syncNow();
  const unsynced = await countUnsynced();
  const ok = await confirmDialog({
    title: 'Sign out?',
    text: unsynced
      ? `${unsynced} note${unsynced === 1 ? " hasn't" : "s haven't"} synced yet. Signing out now will remove ${unsynced === 1 ? 'it' : 'them'} from this device for good. Connect to the internet first to keep ${unsynced === 1 ? 'it' : 'them'}.`
      : 'Your notes are safely synced. They will be removed from this device until you sign in again.',
    ok: 'Sign out',
    danger: unsynced > 0,
  });
  if (!ok) return;
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  await clearLocalData();
  setUser(null);
  state.selectedId = null;
  showAuth();
}

/* ---------- main shell ---------- */

function showShell() {
  const user = getUser();
  app.innerHTML = `
  <div class="shell" id="shell">
    <header class="topbar">
      <div class="brand">${logo(34)}<span>Pocket Notes</span></div>
      <button type="button" class="status" id="status" title=""><span class="status-icon"></span><span class="status-label"></span></button>
      <div class="menu-wrap">
        <button type="button" class="icon-btn on-dark" id="menu-btn" aria-label="Menu" aria-haspopup="true" aria-expanded="false">${icon('more', 24)}</button>
        <div class="menu" id="menu" role="menu" hidden>
          <div class="menu-user">${icon('user', 18)}<span>${esc(user?.email ?? '')}</span></div>
          <button type="button" role="menuitem" data-act="notes">${icon('notes')}All notes</button>
          <button type="button" role="menuitem" data-act="trash">${icon('trash')}Trash</button>
          <button type="button" role="menuitem" data-act="export">${icon('download')}Export all notes (.zip)</button>
          <button type="button" role="menuitem" data-act="sync">${icon('refresh')}Sync now</button>
          <hr>
          <button type="button" role="menuitem" data-act="signout">${icon('logout')}Sign out</button>
        </div>
      </div>
    </header>
    <main class="panes">
      <section class="list-pane" aria-label="Notes">
        <div class="list-head">
          <div class="trash-head" id="trash-head" hidden>
            <button type="button" class="chip-btn" id="trash-back">${icon('back', 18)}Notes</button>
            <h2>Trash</h2>
            <button type="button" class="chip-btn danger" id="empty-trash">Empty trash</button>
          </div>
          <label class="search">${icon('search')}
            <input id="search" type="search" placeholder="Search notes" autocomplete="off" aria-label="Search notes"></label>
          <div class="filters" id="filters" role="group" aria-label="Filter by colour"></div>
        </div>
        <div class="list" id="list"></div>
        <button type="button" class="fab" id="new-btn">${icon('plus', 26)}<span>New note</span></button>
      </section>
      <section class="editor-pane" id="editor-pane" aria-label="Editor">
        <div class="editor-empty" id="editor-empty">
          <div class="empty-art">${logo(96)}</div>
          <p>Pick a note, or start a new one.</p>
        </div>
        <div class="editor" id="editor" hidden>
          <div class="editor-bar">
            <button type="button" class="icon-btn back-btn" id="back-btn" aria-label="Back to notes">${icon('back', 24)}</button>
            <div class="bar-spacer"></div>
            <span class="bar-normal">
              <button type="button" class="tool" id="pin-btn" aria-pressed="false">${icon('pin')}<span>Pin</span></button>
              <span class="color-wrap">
                <button type="button" class="tool" id="color-btn" aria-haspopup="true" aria-expanded="false">${icon('palette')}<span>Colour</span></button>
                <div class="color-pop" id="color-pop" hidden role="menu" aria-label="Note colour"></div>
              </span>
              <button type="button" class="tool" id="delete-btn">${icon('trash')}<span>Delete</span></button>
              <button type="button" class="print-btn" id="print-btn">${icon('printer')}<span>Print</span></button>
            </span>
            <span class="bar-trash" hidden>
              <button type="button" class="tool" id="restore-btn">${icon('restore')}<span>Restore</span></button>
              <button type="button" class="tool danger" id="forever-btn">${icon('x')}<span>Delete forever</span></button>
            </span>
          </div>
          <div class="trash-banner" id="trash-banner" hidden>This note is in the trash. Restore it to edit it.</div>
          <textarea id="body" spellcheck="true" placeholder="Start typing… The first line becomes the title." aria-label="Note text"></textarea>
          <div class="editor-foot">
            <span id="edited"></span>
            <button type="button" class="btn-link small" id="pdf-btn">${icon('file', 16)}Can't print? Share as PDF</button>
          </div>
        </div>
      </section>
    </main>
  </div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>`;

  wireShell();
  render();
}

function wireShell() {
  const menuBtn = $('#menu-btn');
  const menu = $('#menu');
  const setMenu = (open: boolean) => {
    menu.hidden = !open;
    menuBtn.setAttribute('aria-expanded', String(open));
  };
  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setMenu(!!menu.hidden);
  });
  document.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('.menu-wrap')) setMenu(false);
    if (!(e.target as HTMLElement).closest('.color-wrap')) setColorPop(false);
  });
  menu.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!b) return;
    setMenu(false);
    switch (b.dataset.act) {
      case 'notes':
        setView('notes');
        break;
      case 'trash':
        setView('trash');
        break;
      case 'export': {
        const n = await exportAll();
        toast(n ? `Exported ${n} note${n === 1 ? '' : 's'}. Check your Downloads.` : 'There are no notes to export yet.');
        break;
      }
      case 'sync':
        if (!navigator.onLine) toast("You're offline. Notes will sync when you're back online.");
        else await syncNow({ full: true });
        break;
      case 'signout':
        await signOut();
        break;
    }
  });

  $('#status').addEventListener('click', () => {
    if ($('#status').dataset.s === 'signin') showAuth({ reauth: true });
    else if (navigator.onLine) void syncNow({ full: true });
    else toast("You're offline. Your notes are saved on this device and will sync later.");
  });

  const search = $<HTMLInputElement>('#search');
  search.value = state.query;
  search.addEventListener('input', () => {
    state.query = search.value;
    renderList();
  });

  $('#filters').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-color]');
    if (!b) return;
    const c = b.dataset.color || null;
    state.colorFilter = state.colorFilter === c ? null : c;
    renderList();
  });

  $('#list').addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const card = target.closest<HTMLElement>('.note-card');
    if (!card) return;
    const id = card.dataset.id!;
    const act = target.closest<HTMLButtonElement>('button[data-act]')?.dataset.act;
    if (act === 'restore') return void doRestore(id);
    if (act === 'forever') return void doForever(id);
    openNote(id);
  });
  $('#list').addEventListener('keydown', (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>('.note-card');
    if (card && (e.key === 'Enter' || e.key === ' ') && e.target === card) {
      e.preventDefault();
      openNote(card.dataset.id!);
    }
  });

  $('#new-btn').addEventListener('click', () => newNote());
  $('#trash-back').addEventListener('click', () => setView('notes'));
  $('#empty-trash').addEventListener('click', async () => {
    const ids = state.notes.filter((n) => n.deleted).map((n) => n.id);
    if (!ids.length) return;
    const ok = await confirmDialog({
      title: 'Empty the trash?',
      text: `${ids.length} note${ids.length === 1 ? '' : 's'} will be deleted for good, on all your devices. This can't be undone.`,
      ok: 'Empty trash',
      danger: true,
    });
    if (!ok) return;
    state.selectedId = null;
    await purgeNotes(ids);
    toast('Trash emptied.');
  });

  const body = $<HTMLTextAreaElement>('#body');
  body.addEventListener('input', () => {
    const id = state.selectedId;
    if (!id) return;
    lastLocalBody = body.value;
    void updateNote(id, { body: body.value });
    renderFoot(body.value);
  });

  $('#back-btn').addEventListener('click', () => goBack());
  $('#pin-btn').addEventListener('click', () => {
    const n = current();
    if (n) void updateNote(n.id, { pinned: !n.pinned });
  });
  $('#color-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    setColorPop(!!$("#color-pop").hidden);
  });
  $('#color-pop').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-color]');
    const n = current();
    if (!b || !n) return;
    void updateNote(n.id, { color: b.dataset.color || null });
    setColorPop(false);
  });
  $('#delete-btn').addEventListener('click', () => {
    const n = current();
    if (n) void doDelete(n.id);
  });
  $('#print-btn').addEventListener('click', () => {
    const n = current();
    if (n) printNote(n);
  });
  $('#pdf-btn').addEventListener('click', async () => {
    const n = current();
    if (!n) return;
    toast('Making a PDF…', undefined, 2500);
    const r = await shareNotePdf(n).catch(() => null);
    if (r === 'downloaded') toast('PDF saved to your Downloads. Open it to print.');
    else if (r === null) toast("Sorry, the PDF couldn't be made.");
  });
  $('#restore-btn').addEventListener('click', () => {
    const n = current();
    if (n) void doRestore(n.id);
  });
  $('#forever-btn').addEventListener('click', () => {
    const n = current();
    if (n) void doForever(n.id);
  });
}

function setColorPop(open: boolean) {
  const pop = document.getElementById('color-pop');
  if (!pop) return;
  if (open) {
    const n = current();
    pop.innerHTML =
      `<button type="button" data-color="" class="swatch none ${!n?.color ? 'on' : ''}" aria-label="No colour" title="No colour">${icon('x', 16)}</button>` +
      COLORS.map(
        (c) =>
          `<button type="button" data-color="${c.id}" class="swatch ${n?.color === c.id ? 'on' : ''}" style="--c:${c.hex}" aria-label="${c.name}" title="${c.name}">${n?.color === c.id ? icon('check', 16) : ''}</button>`,
      ).join('');
  }
  pop.hidden = !open;
  $('#color-btn')?.setAttribute('aria-expanded', String(open));
}

const current = () => state.notes.find((n) => n.id === state.selectedId) ?? null;

/* ---------- actions ---------- */

function newNote() {
  if (state.view === 'trash') setView('notes');
  state.query = '';
  const s = document.getElementById('search') as HTMLInputElement | null;
  if (s) s.value = '';
  const { note } = createNote({ color: state.colorFilter });
  state.notes = [note, ...state.notes];
  openNote(note.id, { focus: true });
}

/** A new note that was never typed in is thrown away when you leave it. */
async function dropIfEmpty(id: string | null) {
  if (!id) return;
  const n = await db.notes.get(id);
  if (n && !n.deleted && !n.body.trim() && n.server_updated_at === null && !n.dirty) await db.notes.delete(id);
}

function openNote(id: string, opts: { focus?: boolean } = {}) {
  if (state.selectedId && state.selectedId !== id) void dropIfEmpty(state.selectedId);
  state.selectedId = id;
  const n = current();
  const body = $<HTMLTextAreaElement>('#body');
  body.value = n?.body ?? '';
  lastLocalBody = body.value;
  body.scrollTop = 0;
  if (isPhone()) {
    state.phonePane = 'editor';
    if (!state.pushedHistory) {
      history.pushState({ pn: 'editor' }, '');
      state.pushedHistory = true;
    }
  }
  setColorPop(false);
  render();
  if (opts.focus) body.focus();
}

function closeEditor() {
  void dropIfEmpty(state.selectedId);
  state.phonePane = 'list';
  if (isPhone()) state.selectedId = null;
  render();
}

function goBack() {
  if (state.pushedHistory) history.back();
  else closeEditor();
}

window.addEventListener('popstate', () => {
  if (state.pushedHistory) {
    state.pushedHistory = false;
    closeEditor();
  }
});

function setView(v: 'notes' | 'trash') {
  state.view = v;
  state.colorFilter = null;
  if (state.selectedId) {
    const n = current();
    if (!n || n.deleted !== (v === 'trash')) {
      void dropIfEmpty(state.selectedId);
      state.selectedId = null;
      state.phonePane = 'list';
    }
  }
  render();
}

async function doDelete(id: string) {
  await softDelete(id);
  if (isPhone()) goBack();
  else state.selectedId = null;
  render();
  toast('Moved to trash.', { label: 'Undo', fn: () => void restoreNote(id) }, 7000);
}

async function doRestore(id: string) {
  await restoreNote(id);
  if (state.selectedId === id && !isPhone()) state.selectedId = null;
  if (state.selectedId === id && isPhone()) goBack();
  toast('Note restored.', { label: 'Show it', fn: () => { setView('notes'); openNote(id); } });
}

async function doForever(id: string) {
  const ok = await confirmDialog({
    title: 'Delete this note forever?',
    text: "It will be removed from all your devices. This can't be undone.",
    ok: 'Delete forever',
    danger: true,
  });
  if (!ok) return;
  if (state.selectedId === id) {
    if (isPhone()) goBack();
    state.selectedId = null;
  }
  await purgeNotes([id]);
  toast('Deleted forever.');
}

/* ---------- rendering ---------- */

function visibleNotes(): Note[] {
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
  const trash = state.view === 'trash';
  return state.notes
    .filter((n) => n.deleted === trash)
    .filter((n) => !state.colorFilter || n.color === state.colorFilter)
    .filter((n) => {
      if (!words.length) return true;
      const b = n.body.toLowerCase();
      return words.every((w) => b.includes(w));
    })
    .sort((a, b) => (trash ? 0 : Number(b.pinned) - Number(a.pinned)) || (a.client_updated_at < b.client_updated_at ? 1 : -1));
}

function highlight(text: string, words: string[]) {
  let html = esc(text);
  if (!words.length) return html;
  const re = new RegExp(`(${words.map((w) => escRe(esc(w))).join('|')})`, 'gi');
  html = html.replace(re, '<mark>$1</mark>');
  return html;
}

function snippet(body: string, words: string[]) {
  const pv = previewOf(body);
  if (!words.length) return pv;
  const title = titleOf(body).toLowerCase();
  if (words.every((w) => title.includes(w)) || words.some((w) => pv.toLowerCase().includes(w))) return pv;
  const flat = body.replace(/\s+/g, ' ');
  const i = flat.toLowerCase().indexOf(words.find((w) => flat.toLowerCase().includes(w)) ?? '');
  if (i < 0) return pv;
  const start = Math.max(0, i - 30);
  return (start > 0 ? '…' : '') + flat.slice(start, i + 90);
}

function cardHtml(n: Note, words: string[]) {
  const c = colorById(n.color);
  const title = titleOf(n.body) || 'New note';
  const sel = n.id === state.selectedId;
  const trash = state.view === 'trash';
  return `<div class="note-card ${c ? 'has-color' : ''} ${sel ? 'selected' : ''}" data-id="${n.id}" role="button" tabindex="0"
    ${sel ? 'aria-current="true"' : ''} style="${c ? `--c:${c.hex}` : ''}">
    <span class="stripe" aria-hidden="true"></span>
    <span class="nc-main">
      <span class="nc-title">${n.pinned && !trash ? `<span class="pin-badge" title="Pinned">${icon('pin', 14)}</span>` : ''}${highlight(title, words)}</span>
      <span class="nc-preview">${highlight(snippet(n.body, words), words) || '&nbsp;'}</span>
      <span class="nc-meta">${esc(fmtShort(trash && n.deleted_at ? n.deleted_at : n.client_updated_at))}${trash && n.deleted_at ? ` · ${daysLeft(n.deleted_at)}` : ''}${n.dirty ? ' · <span class="unsynced" title="Not synced yet">●</span>' : ''}</span>
      ${trash ? `<span class="nc-actions"><button type="button" class="chip-btn" data-act="restore">${icon('restore', 16)}Restore</button><button type="button" class="chip-btn danger" data-act="forever">Delete forever</button></span>` : ''}
    </span>
  </div>`;
}

function daysLeft(deletedAt: string) {
  const d = Math.max(0, Math.ceil(TRASH_DAYS - (Date.now() - Date.parse(deletedAt)) / 86_400_000));
  return d <= 1 ? 'deleted tomorrow' : `${d} days left`;
}

function renderList() {
  const list = document.getElementById('list');
  if (!list) return;
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
  const notes = visibleNotes();
  const trash = state.view === 'trash';

  // colour filter chips (only colours in use, plus the active one)
  const inView = new Set(state.notes.filter((n) => n.deleted === trash).map((n) => n.color));
  const used = COLORS.filter((c) => inView.has(c.id) || state.colorFilter === c.id);
  $('#filters').innerHTML = used.length
    ? `<button type="button" class="fchip ${!state.colorFilter ? 'on' : ''}" data-color="">All</button>` +
      used
        .map(
          (c) =>
            `<button type="button" class="fchip dot ${state.colorFilter === c.id ? 'on' : ''}" data-color="${c.id}" style="--c:${c.hex}" aria-pressed="${state.colorFilter === c.id}"><span></span>${c.name}</button>`,
        )
        .join('')
    : '';

  let html = '';
  if (!notes.length) {
    const msg = trash
      ? state.query
        ? 'Nothing in the trash matches your search.'
        : `The trash is empty. Deleted notes stay here for ${TRASH_DAYS} days.`
      : state.query
        ? `No notes match “${esc(state.query)}”.`
        : state.colorFilter
          ? 'No notes with this colour yet.'
          : 'No notes yet. Tap <b>New note</b> to write your first one.';
    html = `<div class="list-empty"><div class="empty-art small">${logo(64)}</div><p>${msg}</p></div>`;
  } else if (trash) {
    html = `<p class="list-note">Notes in the trash are deleted for good after ${TRASH_DAYS} days.</p>` + notes.map((n) => cardHtml(n, words)).join('');
  } else {
    const pinned = notes.filter((n) => n.pinned);
    const rest = notes.filter((n) => !n.pinned);
    if (pinned.length) html += `<h3 class="group">${icon('pin', 14)}Pinned</h3>` + pinned.map((n) => cardHtml(n, words)).join('');
    if (rest.length) html += (pinned.length ? '<h3 class="group">Notes</h3>' : '') + rest.map((n) => cardHtml(n, words)).join('');
  }
  list.innerHTML = html;
  $('#trash-head').hidden = !trash;
  $('#empty-trash').hidden = !state.notes.some((n) => n.deleted);
  $('#new-btn').hidden = trash;
  $<HTMLInputElement>('#search').placeholder = trash ? 'Search the trash' : 'Search notes';
}

function renderFoot(body: string) {
  const n = current();
  const el = document.getElementById('edited');
  if (!el || !n) return;
  const wc = wordCount(body);
  el.textContent = `Edited ${fmtLong(n.client_updated_at)} · ${wc} word${wc === 1 ? '' : 's'}`;
}

function renderEditor() {
  const n = current();
  const editor = $('#editor');
  const empty = $('#editor-empty');
  editor.hidden = !n;
  empty.hidden = !!n;
  if (!n) return;
  const body = $<HTMLTextAreaElement>('#body');
  // A change made on the other device (or a conflict) arrived for the open note.
  if (n.body !== body.value && n.body !== lastLocalBody) {
    const pos = body.selectionStart;
    body.value = n.body;
    lastLocalBody = n.body;
    if (document.activeElement === body) body.setSelectionRange(Math.min(pos, n.body.length), Math.min(pos, n.body.length));
  }
  body.readOnly = n.deleted;
  const c = colorById(n.color);
  editor.style.setProperty('--c', c ? c.hex : 'transparent');
  editor.classList.toggle('has-color', !!c);
  $('.bar-normal').hidden = n.deleted;
  $('.bar-trash').hidden = !n.deleted;
  $('#trash-banner').hidden = !n.deleted;
  $('#pdf-btn').hidden = n.deleted;
  const pin = $('#pin-btn');
  pin.setAttribute('aria-pressed', String(n.pinned));
  pin.classList.toggle('on', n.pinned);
  $('span', pin).textContent = n.pinned ? 'Pinned' : 'Pin';
  const cb = $('#color-btn');
  cb.style.setProperty('--c', c ? c.hex : 'currentColor');
  cb.classList.toggle('has-color', !!c);
  renderFoot(body.value);
}

function render() {
  const shell = document.getElementById('shell');
  if (!shell) return;
  // On a wide screen, keep a note open next to the list.
  if (!isPhone() && !state.selectedId && state.view === 'notes') {
    const first = visibleNotes()[0];
    if (first) {
      state.selectedId = first.id;
      const body = $<HTMLTextAreaElement>('#body');
      body.value = first.body;
      lastLocalBody = first.body;
    }
  }
  if (state.selectedId && !current()) state.selectedId = null;
  shell.dataset.pane = isPhone() && state.selectedId && state.phonePane === 'editor' ? 'editor' : 'list';
  renderList();
  renderEditor();
}

const STATUS: Record<SyncStatus, { label: string; icon: string; tip: string }> = {
  synced: { label: 'Synced', icon: 'cloudCheck', tip: 'All notes are saved online and on this device.' },
  syncing: { label: 'Syncing', icon: 'refresh', tip: 'Sending and getting changes…' },
  offline: { label: 'Saved offline', icon: 'cloudOff', tip: 'Your notes are saved on this device. They will sync when you are back online.' },
  signin: { label: 'Sign in to sync', icon: 'user', tip: 'Tap to sign in again so your notes can sync.' },
};

onStatus((s, detail) => {
  const el = document.getElementById('status');
  if (!el) return;
  const st = STATUS[s];
  el.dataset.s = s;
  $('.status-icon', el).innerHTML = icon(st.icon, 18);
  $('.status-label', el).textContent = st.label;
  el.title = detail || st.tip;
  el.setAttribute('aria-label', `${st.label}. ${detail || st.tip}`);
});

/* ---------- keyboard (Windows) ---------- */

document.addEventListener('keydown', (e) => {
  if (!document.getElementById('shell')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'p') {
    const n = current();
    if (n && !n.deleted) {
      e.preventDefault();
      printNote(n);
    }
  } else if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    $<HTMLInputElement>('#search').focus();
  } else if (e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    newNote();
  } else if (e.key === 'Escape' && isPhone() && state.phonePane === 'editor' && !document.querySelector('dialog[open]')) {
    goBack();
  }
});

phoneMQ.addEventListener('change', () => render());

/* ---------- start ---------- */

liveQuery(() => db.notes.toArray()).subscribe({
  next: (notes) => {
    state.notes = notes;
    render();
  },
  error: (e) => console.error(e),
});

const updateSW = registerSW({
  onNeedRefresh() {
    toast('A new version of Pocket Notes is ready.', { label: 'Update', fn: () => void updateSW(true) }, 60_000);
  },
});

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_IN' && session && !getUser()) {
    // e.g. returning from an email confirmation link
    void onSignedIn({ id: session.user.id, email: session.user.email ?? '' });
  }
});

if (getUser()) {
  showShell();
  void purgeOldTrash();
  startSyncLoop();
} else {
  showAuth();
}
