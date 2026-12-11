# Pocket Notes

A simple, colourful notes app that works offline on an Android phone and a Windows computer, keeps the two in sync, and prints a single note with one button. It is a Progressive Web App (PWA): it installs from the browser, with no app store.

**Live app:** https://jsnschndr-collab.github.io/pocket-notes/

- [End-user guide](docs/USER-GUIDE.md): plain-language instructions for the person using the app
- [Maintenance note](docs/MAINTENANCE.md): resume a paused database, reset a password, redeploy
- [Spec](docs/SPEC.md): what was agreed before building, with the acceptance tests

## How it works

| Part | What it uses | Where it lives |
|---|---|---|
| App | Vite + vanilla TypeScript | `src/` |
| Offline storage | IndexedDB via Dexie | `src/db.ts` |
| Offline app shell, install | Service worker and manifest via vite-plugin-pwa (Workbox) | `vite.config.ts` |
| Sync and sign-in | Supabase free plan (Postgres + Auth, email and password) | `src/sync.ts`, `src/supabase.ts` |
| Printing | `@media print` stylesheet + `window.print()`; PDF fallback with jsPDF and the share sheet | `src/print.ts`, bottom of `src/style.css` |
| Export | One `.txt` per note in a `.zip` (fflate) | `src/export.ts` |
| Hosting | GitHub Pages, served from the `gh-pages` branch | `npm run deploy` (see below) |
| Keep-alive | GitHub Actions reads one row every 3 days so Supabase doesn't pause | `.github/workflows/keepalive.yml` |

### Sync rules

1. Every edit is saved to IndexedDB at once and marked `dirty`.
2. The app syncs when it opens, when the connection comes back, when the window is shown again, 2 seconds after an edit, and every 30 seconds while it's open.
3. **Pull** first: fetch rows whose `server_updated_at` is newer than the last pull (with a 10 s overlap), and merge them in.
4. **Conflicts:** if a note changed here *and* on the server since we last synced, the version with the later `client_updated_at` wins. The losing text is saved as a new note titled `Conflicted copy: <original title>`, so nothing is lost.
5. **Push:** upload every dirty note, then mark it clean.
6. Trash is a soft delete (`deleted = true`). "Delete forever", "Empty trash" and the 30-day clean-up hard-delete the row; the other device removes its copy at its next full sync.

The tests in `tests/sync.test.ts` run two simulated devices against an in-memory copy of the `notes` table to check these rules (`npm test`).

## Where each setting lives

| Setting | Place |
|---|---|
| Supabase URL and publishable key used by the app | `src/config.ts` (safe to be public: Row Level Security protects the data) |
| Trash period (30 days), sync interval (30 s) | `src/config.ts` |
| App name, colours, icons in the install manifest | `vite.config.ts`; icon art in `public/logo.svg` |
| Theme colours | top of `src/style.css`; note colours in `src/colors.ts` |
| Site path (`/pocket-notes/`) | `BASE` in `vite.config.ts` |
| Database tables, trigger, Row Level Security | `supabase/migrations/` (already applied to the project) |
| Keep-alive settings | none: `keepalive.yml` reads the URL and publishable key from `src/config.ts`, so there are no secrets to manage |
| Sign-up on/off, email confirmation, password rules | Supabase dashboard > Authentication > Sign In / Providers |
| Users (add, delete, reset password) | Supabase dashboard > Authentication > Users |

**Never** put the Supabase `service_role` / secret key in this repository or in the app.

## Supabase project

- Project: `pocket-notes`, ref `gegpgdcbgxafwpxjgbmm`, region Canada (Central), free plan
- Dashboard: https://supabase.com/dashboard/project/gegpgdcbgxafwpxjgbmm
- Tables: `notes` (Row Level Security: users see only their own rows) and `heartbeat` (one public row for the keep-alive)

### One-time sign-in setup

1. **Before** the user creates their account: Dashboard > Authentication > Sign In / Providers > Email > turn **off** "Confirm email", and save. (Supabase's built-in email only reaches members of your Supabase team, so a confirmation email would never arrive.)
2. The user opens the app, taps **Create account**, and picks a password.
3. **After** that: Authentication > Sign In / Providers > turn **off** "Allow new users to sign up", and save. Strangers can no longer register.

### Adding another person later

Turn "Allow new users to sign up" back on, let them create their account in the app, then turn it off again. Each person sees only their own notes.

## Develop and deploy

```powershell
npm install
npm run dev        # local dev server
npm test           # two-device sync tests
npm run build      # type-check and build to dist/
npm run preview    # serve the built app at http://localhost:4173/pocket-notes/
```

To publish a change, run `npm run deploy`. It runs the tests, builds, and pushes `dist/` to the `gh-pages` branch, which GitHub Pages serves within a minute or two. Installed copies pick up the new version the next time they're opened, or right away when the user taps **Update** on the "new version" notice.

To regenerate the icons after changing `public/logo.svg`: `npm run icons` (the maskable icon was rendered separately as a full-bleed version; see git history).
