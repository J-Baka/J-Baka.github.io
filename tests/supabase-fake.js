/* A local stand-in for the storefront's Supabase project, so tests can go all the way through
   submission without creating anything on the live one.

   The database part is real: supabase/001_storefront.sql runs in PGlite (Postgres compiled to
   WebAssembly, in this process), so its row level security, pricing function and status job
   are what the tests exercise. Only the services around Postgres are imitated, and only as
   far as src/lib/store-api.js uses them: Auth (guest sign-in), the REST API and Realtime.
   Any other call is refused and fails the test (see `unexpected`). */
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = new URL('../supabase/001_storefront.sql', import.meta.url);

// What a hosted Supabase project already has before the migration runs.
const PLATFORM = `
  create role anon;
  create role authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;

  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create table auth.users (
    id uuid primary key, is_anonymous boolean not null default false, created_at timestamptz not null default now()
  );
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;

  -- pg_cron isn't available in PGlite: record the jobs, and let the tests run them.
  create schema cron;
  create table cron.job (jobname text primary key, schedule text, command text);
  create function cron.schedule(name text, schedule text, command text) returns void language sql as
    $$ insert into cron.job values (name, schedule, command) $$;

  create publication supabase_realtime;
`;

// Reports changes to store_requests, as Realtime does by reading the replication log.
const CHANGE_FEED = `
  create function public.test_notify_change() returns trigger language plpgsql as $$
  begin
    perform pg_notify('store_changes', json_build_object('type', tg_op, 'record', new)::text);
    return null;
  end $$;
  create trigger test_notify_change after insert or update on public.store_requests
    for each row execute function public.test_notify_change();
`;

/** Start a database with the storefront migration applied. */
export async function createStoreDb() {
  const db = await PGlite.create();
  const migration = await readFile(MIGRATION, 'utf8');
  await db.exec(PLATFORM);
  await db.exec(migration.replace(/create extension if not exists pg_cron;/, ''));
  await db.exec(CHANGE_FEED);
  return db;
}

const ident = (name) => {
  if (!/^[a-z_]+$/.test(name)) throw new Error(`Unsupported name in a REST call: ${name}`);
  return `"${name}"`;
};

// "a, b, child(c, d)" -> SQL select list. Child rows are joined on request_id, the one relation there is.
function selectList(select, table) {
  return select.match(/\w+(\([^)]*\))?/g).map((part) => {
    const [, name, inner] = part.match(/^(\w+)(?:\((.*)\))?$/);
    if (inner === undefined) return `t.${ident(name)}`;
    if (table !== 'store_requests') throw new Error(`Unsupported nested select on ${table}`);
    const cols = inner.split(',').map((c) => `c.${ident(c.trim())}`).join(', ');
    return `(select coalesce(json_agg(x), '[]') from (select ${cols} from public.${ident(name)} c where c.request_id = t.id) x) as ${ident(name)}`;
  }).join(', ');
}

// An unsigned token in JWT form. Only this fake reads it.
function session(userId) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: userId, role: 'authenticated', is_anonymous: true, iat: now, exp: now + 3600 };
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(claims)}.${b64('fake')}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: claims.exp,
    refresh_token: randomUUID(),
    user: { id: userId, aud: 'authenticated', role: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
  };
}

function userIdFrom(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub ?? null;
  } catch {
    return null; // the publishable key, i.e. not signed in
  }
}

export class FakeSupabase {
  constructor(db) {
    this.db = db;
    this.userIds = []; // guests created, in order
    this.unexpected = []; // calls this fake doesn't know
    this.channels = new Set(); // joined Realtime channels
  }

  /** Answer everything `page` sends to Supabase. */
  async attach(page) {
    this.stopListening ??= await this.db.listen('store_changes', (msg) => this.broadcast(JSON.parse(msg)));
    await page.route(/supabase\.co\//, (route) => this.handle(route));
    await page.routeWebSocket(/supabase\.co\//, (ws) => this.connect(ws));
  }

  async close() {
    await this.stopListening?.();
  }

  /** Run SQL as a visitor: their role, their auth.uid(), so grants and RLS apply. */
  asVisitor(userId, sql, params) {
    return this.db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.sub', $1, true)`, [userId ?? '']);
      await tx.exec(`set local role ${userId ? 'authenticated' : 'anon'}`);
      return (await tx.query(sql, params)).rows;
    });
  }

  /** Run the scheduled status job as if `seconds` had passed since each request last changed. */
  async runStatusJob({ seconds = 20 } = {}) {
    const { rows } = await this.db.query(`select command from cron.job where jobname = 'store-advance-requests'`);
    await this.db.transaction(async (tx) => {
      await tx.exec(`set local session_replication_role = replica`); // moving the clock isn't a change to report
      await tx.query(`update public.store_requests set status_changed_at = status_changed_at - make_interval(secs => $1)`, [seconds]);
    });
    await this.db.exec(rows[0].command);
  }

  /* ---------- Auth and REST ---------- */

  async handle(route) {
    const req = route.request();
    const url = new URL(req.url());
    const call = `${req.method()} ${url.pathname}`;
    const userId = userIdFrom(req.headers().authorization?.replace('Bearer ', '') ?? '');
    try {
      if (call === 'POST /auth/v1/signup') {
        const id = randomUUID();
        await this.db.query('insert into auth.users (id, is_anonymous) values ($1, true)', [id]);
        this.userIds.push(id);
        return await route.fulfill({ json: session(id) });
      }
      if (call === 'POST /rest/v1/rpc/store_submit_request') {
        const [{ row }] = await this.asVisitor(userId, 'select to_json(r)::text as row from public.store_submit_request() r');
        return await route.fulfill({ contentType: 'application/json', body: row });
      }
      if (call === 'POST /rest/v1/store_carts' && req.headers().prefer?.includes('resolution=merge-duplicates')) {
        const body = req.postDataJSON();
        const cols = Object.keys(body).map(ident);
        await this.asVisitor(
          userId,
          `insert into public.store_carts (${cols}) select ${cols} from json_populate_record(null::public.store_carts, $1::json)
           on conflict (user_id) do update set ${cols.map((c) => `${c} = excluded.${c}`)}`,
          [JSON.stringify(body)]
        );
        return await route.fulfill({ status: 201, body: '' });
      }
      if (call === 'GET /rest/v1/store_carts' || call === 'GET /rest/v1/store_requests') {
        const table = url.pathname.split('/').pop();
        const { select, order, limit, ...other } = Object.fromEntries(url.searchParams);
        if (Object.keys(other).length) throw new Error(`Unsupported REST filters: ${Object.keys(other)}`);
        let sql = `select ${selectList(select, table)} from public.${ident(table)} t`;
        if (order) {
          const [col, dir] = order.split('.');
          sql += ` order by t.${ident(col)} ${dir === 'desc' ? 'desc' : 'asc'}`;
        }
        if (limit) sql += ` limit ${Number(limit)}`;
        const [{ rows }] = await this.asVisitor(userId, `select coalesce(json_agg(q), '[]')::text as rows from (${sql}) q`);
        return await route.fulfill({ contentType: 'application/json', body: rows });
      }
      this.unexpected.push(call);
      return await route.fulfill({ status: 501, json: { message: `Not faked: ${call}` } });
    } catch (err) {
      if (!err.code) this.unexpected.push(`${call}: ${err.message}`); // not from Postgres: a gap in this fake
      return await route.fulfill({ status: 400, json: { code: err.code, message: err.message } });
    }
  }

  /* ---------- Realtime ---------- */

  connect(ws) {
    ws.onMessage(async (raw) => {
      const [joinRef, ref, topic, event, payload] = JSON.parse(raw);
      const reply = (response = {}) => ws.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response }]));
      if (event === 'phx_join') {
        const bindings = (payload.config.postgres_changes ?? []).map((b, i) => ({ ...b, id: i + 1 }));
        reply({ postgres_changes: bindings });
        this.channels.add({ ws, topic, bindings, userId: userIdFrom(payload.access_token ?? '') });
        return;
      }
      if (event === 'access_token') {
        for (const c of this.channels) if (c.ws === ws && c.topic === topic) c.userId = userIdFrom(payload.access_token ?? '');
        return;
      }
      if (event === 'phx_leave') for (const c of this.channels) if (c.ws === ws && c.topic === topic) this.channels.delete(c);
      reply();
    });
    ws.onClose(() => {
      for (const c of this.channels) if (c.ws === ws) this.channels.delete(c);
    });
  }

  // Sends a change to the channels that asked for it, if RLS lets their visitor see the row.
  async broadcast({ type, record }) {
    const { rows: published } = await this.db.query(
      `select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'store_requests'`
    );
    if (!published.length) return;
    const { rows: columns } = await this.db.query(
      `select a.attname as name, t.typname as type from pg_attribute a join pg_type t on t.oid = a.atttypid
        where a.attrelid = 'public.store_requests'::regclass and a.attnum > 0 and not a.attisdropped order by a.attnum`
    );
    for (const { ws, topic, bindings, userId } of [...this.channels]) {
      const ids = bindings
        .filter((b) => (b.event === '*' || b.event === type) && b.schema === 'public' && b.table === 'store_requests')
        .filter((b) => {
          if (!b.filter) return true;
          const [, col, value] = b.filter.match(/^(\w+)=eq\.(.*)$/);
          return String(record[col]) === value;
        })
        .map((b) => b.id);
      if (!ids.length) continue;
      const visible = await this.asVisitor(userId, 'select 1 from public.store_requests where id = $1', [record.id]);
      if (!visible.length) continue;
      const data = { schema: 'public', table: 'store_requests', type, commit_timestamp: new Date().toISOString(), columns, record, old_record: { id: record.id }, errors: null };
      ws.send(JSON.stringify([null, null, topic, 'postgres_changes', { ids, data }]));
    }
  }
}
