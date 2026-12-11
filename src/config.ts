// Public settings for the Supabase project "pocket-notes".
// The publishable key is meant to be in the browser: Row Level Security decides what each user can read or write.
// NEVER put the service_role / secret key here or anywhere in this repository.
export const SUPABASE_URL = 'https://gegpgdcbgxafwpxjgbmm.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_Z1cG1pvBjyk1AlwIXDCGLg_64Vupe_I';

/** How long a note stays in the trash before it is deleted for good. */
export const TRASH_DAYS = 30;
/** How often to check for changes from the other device while the app is open and visible. */
export const POLL_MS = 30_000;
