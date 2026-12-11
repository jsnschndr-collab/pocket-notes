# Pocket Notes: spec v1 (agreed 2026-12-10)

**Goal:** A free, colourful, Simplenote-style notes app that one non-technical person installs on an Android phone and a Windows PC, uses offline, syncs automatically, and prints from with one button.

**Success:** With only the user guide, the end user installs on both devices, signs in once, writes a note on the phone in airplane mode, and sees it on the PC within a minute of reconnecting, then prints it.

**Users:** one non-technical end user (maybe a few later); Jason as owner and maintainer.

## Decisions

- Name **Pocket Notes**. Garden theme: green-to-lime gradient header, mint-white background, forest dark mode that follows the device. Large, high-contrast text.
- Per-note colour labels (none, green, lime, sky, sunshine, coral, lavender): stripe and tint in the list, filter by colour; one `color` column that syncs.
- Hosting: GitHub Pages under `jsnschndr-collab`, public repo, deployed by GitHub Actions.
- Supabase: new free project, Canada (Central).
- Account: the end user signs up once in the app; then Jason turns off public sign-ups. README explains adding people later.
- Printing: any printer; the guide points to Mopria Print Service or the printer maker's plug-in.

## Must-haves and acceptance tests

| # | Must-have | Test |
|---|---|---|
| 1 | Installs without an app store | Chrome on Android "Install app" puts an icon on the home screen; Edge or Chrome on Windows puts it in the Start menu. |
| 2 | Works offline | Airplane mode on: the app opens, shows existing notes, and can create, edit and delete. |
| 3 | Syncs | A note made offline on device A appears on device B within 60 s of A reconnecting. |
| 4 | No lost text when both edit | Same note edited on both devices offline: the newer version plus a "Conflicted copy: [title]" note. |
| 5 | Trash | A deleted note disappears on both devices and can be restored; the trash empties itself after 30 days. |
| 6 | Print | One Print button; the printout has only the note's title and text at about 12 pt. Android fallback "Share as PDF". |
| 7 | Search | Any word in a note's body finds it. |
| 8 | Private | An unknown person can't sign up or read notes. Row Level Security on; no service role key in the repo. |
| 9 | Export | One button downloads a .zip of .txt files, one per note. |
| 10 | Pin and colour | Pinned notes stay on top; colour labels show and sync. |
| 11 | Simple layout | Phone: list, then editor, with a big New note button. Windows: list and editor side by side. Auto-save, no Save button. |

**Out of scope:** rich text, images, checklists, sharing between people, native or store apps, Simplenote branding, custom domain, in-app "forgot password".

**Reject if:** any note text is lost, a printout shows app buttons or the list, the end user needs to do anything technical beyond install and sign-in, a paid service is needed, or a secret key is in the code.
