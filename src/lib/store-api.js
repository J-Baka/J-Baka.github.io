/* =============================================================
   Supabase backend for the storefront demo.

   Each visitor gets an anonymous Supabase Auth user, created the
   first time they add something to the cart (not on page load, so
   drive-by visits don't create users). The session is kept in
   localStorage, so the cart and past requests survive a reload.

   Row level security does the access control: a visitor can only
   read and write their own cart and read their own requests.
   Requests are created by the store_submit_request() database
   function, which prices the cart from store_products. A pg_cron
   job moves requests along, and Realtime pushes each change here.
   Schema: supabase/001_storefront.sql
   ============================================================= */

// Both are public by design: the publishable key only grants what RLS allows.
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://bjdnowblegsnshkuleax.supabase.co';
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_cPSBwSqR8jd56yglgKxgew_ypUpkkAa';
const STORAGE_KEY = 'jbaka-storefront-auth';

let clientPromise;

// Loaded on demand so the Supabase client isn't in the page's first download.
function client() {
  clientPromise ??= import('@supabase/supabase-js').then(({ createClient }) =>
    createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { storageKey: STORAGE_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    })
  );
  return clientPromise;
}

/** True if this browser already has a storefront session (checked without loading the client). */
export function hasSavedSession() {
  try {
    return !!localStorage.getItem(STORAGE_KEY);
  } catch {
    return false;
  }
}

function fail(error, fallback) {
  if (!error) return;
  if (error.code === 'anonymous_provider_disabled') throw new Error('Saving is switched off on the server right now.');
  if (error.status === 429 || error.code === 'over_request_rate_limit') throw new Error('Too many sign-ins from this network. Try again later.');
  throw new Error(error.message || fallback);
}

/** The current user id, signing in anonymously if needed. */
export async function ensureUser() {
  const sb = await client();
  const { data } = await sb.auth.getSession();
  if (data.session) return data.session.user.id;
  const { data: signedIn, error } = await sb.auth.signInAnonymously();
  fail(error, 'Could not start a guest session.');
  return signedIn.user.id;
}

/** The current user id if already signed in, else null. */
export async function currentUser() {
  if (!hasSavedSession()) return null;
  const sb = await client();
  const { data } = await sb.auth.getSession();
  return data.session?.user.id ?? null;
}

/** Saved cart lines: [{ id, quantity, option }] */
export async function loadCart() {
  const sb = await client();
  const { data, error } = await sb.from('store_carts').select('lines').maybeSingle();
  fail(error, 'Could not load the saved cart.');
  return data?.lines ?? [];
}

export async function saveCart(lines) {
  const sb = await client();
  const userId = await ensureUser();
  const { error } = await sb
    .from('store_carts')
    .upsert({ user_id: userId, lines: lines.map(({ id, quantity, option }) => ({ id, quantity, option })), updated_at: new Date().toISOString() });
  fail(error, 'Could not save the cart.');
}

/** Turn the saved cart into a request (priced by the database). Returns the request row. */
export async function submitRequest() {
  const sb = await client();
  const { data, error } = await sb.rpc('store_submit_request');
  fail(error, 'Could not submit the request.');
  return data;
}

/** The visitor's most recent requests, with their lines. */
export async function listRequests(limit = 5) {
  const sb = await client();
  const { data, error } = await sb
    .from('store_requests')
    .select('id, request_number, status, total, created_at, status_changed_at, store_request_lines(product_id, name, quantity, option)')
    .order('created_at', { ascending: false })
    .limit(limit);
  fail(error, 'Could not load your requests.');
  return data;
}

/** Calls onChange(row) whenever one of the visitor's requests is inserted or updated. Returns an unsubscribe function. */
export async function watchRequests(userId, onChange) {
  const sb = await client();
  const channel = sb
    .channel(`store-requests-${userId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'store_requests', filter: `user_id=eq.${userId}` }, (payload) =>
      onChange(payload.new)
    )
    .subscribe();
  return () => sb.removeChannel(channel);
}
