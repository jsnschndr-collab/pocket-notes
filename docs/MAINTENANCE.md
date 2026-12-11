# Pocket Notes: maintenance note (for Jason)

Everything runs on free plans: GitHub (repo, Pages, Actions) and Supabase (database and sign-in). You own all three.

| What | Where |
|---|---|
| Live app | https://jsnschndr-collab.github.io/pocket-notes/ |
| Code | https://github.com/jsnschndr-collab/pocket-notes |
| Database dashboard | https://supabase.com/dashboard/project/gegpgdcbgxafwpxjgbmm |
| Deploy and keep-alive runs | GitHub repo > **Actions** tab |

## If notes stop syncing: resume a paused Supabase project

Supabase pauses a free project after about a week with too little activity. The **Keep Supabase awake** workflow reads the database every 3 days to prevent this. If it still happens (the user sees **Saved offline** even with internet, and the keep-alive run in the Actions tab shows a red ✗):

1. Open the database dashboard link above and sign in.
2. If the project shows **Paused**, click **Resume project** (or **Restore**). It takes a few minutes. No data is lost.
3. In GitHub > **Actions** > **Keep Supabase awake** > **Run workflow**, to check that it's green again.

The user doesn't need to do anything. Their notes were saved on their devices and will sync once the project is back.

**The keep-alive has no secrets.** It reads the Supabase URL and publishable key from `src/config.ts` (public values, the same ones the app uses). If you ever move to a new Supabase project, change them there and both the app and the keep-alive follow.

## Reset the user's password

Supabase's built-in email only reaches members of your Supabase team, so "Send password recovery" won't reach the user. Set a new password yourself:

1. Database dashboard > **SQL Editor** > **New query**.
2. Paste this, putting in their email and a temporary password, and click **Run**:

   ```sql
   update auth.users
   set encrypted_password = extensions.crypt('TEMPORARY-PASSWORD-HERE', extensions.gen_salt('bf'))
   where email = 'their.email@example.com';
   ```

3. It should say **1 row affected**. Give them the new password. Devices that are already signed in stay signed in. A device that asks them to sign in again ("Sign in to sync") takes the new password.

## Redeploy after a change

- **Normal way:** change the code, commit, and push to `main`. The **Deploy to GitHub Pages** workflow tests, builds and publishes it in about two minutes.
- **Re-run without a change:** GitHub > **Actions** > **Deploy to GitHub Pages** > **Run workflow**.
- Installed apps get the new version the next time they're opened (or right away if the user taps **Update** on the notice).

## Sign-up settings (Supabase > Authentication > Sign In / Providers)

- **Allow new users to sign up:** keep **off**. Turn it on only while adding a new person, then off again.
- **Confirm email:** keep **off** (the built-in email can't reach outside your team).

## Other checks

- Supabase dashboard > **Advisors** shows security and performance warnings. There were none at launch.
- A full backup any time: the app's ⋮ menu > **Export all notes (.zip)**, or Supabase > **Table Editor** > `notes` > export to CSV.
