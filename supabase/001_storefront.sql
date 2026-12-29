-- Storefront demo: saved carts, submitted requests and live status updates.
-- Applied to the shared Supabase project (the same one the DocGen service uses).
--
-- Who can do what
--   * Visitors sign in anonymously (Supabase Auth), so each gets a user id and a JWT with
--     role "authenticated". Nobody can sign in with a password; there are no real accounts.
--   * Products are public (read only).
--   * A visitor can read and write only their own cart (RLS: user_id = auth.uid()).
--   * Requests are read only to their owner. They are created only through
--     store_submit_request(), which prices the cart from store_products, so a visitor can't
--     choose their own prices or skip the limits.
--   * A pg_cron job moves requests Submitted -> Approved -> Ordered -> Fulfilled. The page
--     subscribes to its own rows through Supabase Realtime, which applies the same RLS.

create extension if not exists pg_cron;

/* ---------- products ---------- */

create table public.store_products (
  id         text primary key,
  name       text not null,
  price      numeric(10, 2) not null check (price >= 0),
  options    text[]          -- allowed values for the product's one option, null if none
);

insert into public.store_products (id, name, price, options) values
  ('LAP-14',  'Laptop 14"',               1299, array['US English', 'US International', 'Spanish']),
  ('MON-27',  '27" Monitor',               329, array['Height-adjustable', 'Monitor arm']),
  ('HDS-01',  'Noise-Cancelling Headset',  179, array['Over-ear', 'On-ear']),
  ('DCK-02',  'Docking Station',           219, null),
  ('PHN-11',  'Mobile Phone',              699, array['Graphite', 'Silver']),
  ('LIC-CRM', 'CRM User License',          150, array['Standard user', 'Service agent', 'Read only']);

/* ---------- carts ---------- */

-- One cart per visitor. lines: [{ "id": "LAP-14", "quantity": 1, "option": "US English" }]
create table public.store_carts (
  user_id     uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  lines       jsonb not null default '[]'::jsonb
              check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) <= 6 and pg_column_size(lines) < 4096),
  updated_at  timestamptz not null default now()
);

/* ---------- requests ---------- */

create type public.store_request_status as enum ('Submitted', 'Approved', 'Ordered', 'Fulfilled');

create table public.store_requests (
  id              bigint generated always as identity primary key,
  request_number  text not null unique,
  user_id         uuid not null references auth.users (id) on delete cascade,
  status          public.store_request_status not null default 'Submitted',
  subtotal        numeric(10, 2) not null,
  tax             numeric(10, 2) not null,
  total           numeric(10, 2) not null,
  created_at      timestamptz not null default now(),
  status_changed_at timestamptz not null default now()
);
create index store_requests_user_idx on public.store_requests (user_id, created_at desc);
create index store_requests_open_idx on public.store_requests (status_changed_at) where status <> 'Fulfilled';

create table public.store_request_lines (
  request_id  bigint not null references public.store_requests (id) on delete cascade,
  product_id  text not null references public.store_products (id),
  name        text not null,
  unit_price  numeric(10, 2) not null,
  quantity    smallint not null check (quantity between 1 and 5),
  option      text,
  primary key (request_id, product_id)
);
create index store_request_lines_product_idx on public.store_request_lines (product_id);

/* ---------- row level security ---------- */

alter table public.store_products enable row level security;
alter table public.store_carts enable row level security;
alter table public.store_requests enable row level security;
alter table public.store_request_lines enable row level security;

revoke all on public.store_products, public.store_carts, public.store_requests, public.store_request_lines from anon, authenticated;
grant select on public.store_products to anon, authenticated;
grant select, insert, update, delete on public.store_carts to authenticated;
grant select on public.store_requests, public.store_request_lines to authenticated;

create policy "Products are public" on public.store_products
  for select to anon, authenticated using (true);

-- (select auth.uid()) is evaluated once per query instead of once per row.
create policy "Own cart" on public.store_carts
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "Own requests" on public.store_requests
  for select to authenticated using (user_id = (select auth.uid()));

create policy "Own request lines" on public.store_request_lines
  for select to authenticated
  using (exists (select 1 from public.store_requests r where r.id = request_id and r.user_id = (select auth.uid())));

/* ---------- submitting a request ---------- */

-- Turns the caller's saved cart into a request. Prices come from store_products, never from
-- the browser. security definer so it can write requests, which visitors can't insert
-- directly; it only ever acts on auth.uid()'s own cart.
create function public.store_submit_request()
returns public.store_requests
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  cart jsonb;
  req public.store_requests;
  sub numeric(10, 2);
begin
  if uid is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;

  if (select count(*) from public.store_requests where user_id = uid and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many requests in the last hour. Try again later.' using errcode = 'P0001';
  end if;

  select lines into cart from public.store_carts where user_id = uid for update;
  if cart is null or jsonb_array_length(cart) = 0 then
    raise exception 'The cart is empty' using errcode = 'P0001';
  end if;

  -- Validate every line against the catalog (and one line per product).
  if (select count(distinct l.id) from jsonb_to_recordset(cart) as l(id text)) <> jsonb_array_length(cart) then
    raise exception 'The cart lists a product more than once' using errcode = 'P0001';
  end if;
  if exists (
    select 1
      from jsonb_to_recordset(cart) as l(id text, quantity int, option text)
      left join public.store_products p on p.id = l.id
     where p.id is null
        or l.quantity is null or l.quantity not between 1 and 5
        or (p.options is null and l.option is not null)
        or (p.options is not null and (l.option is null or not (l.option = any (p.options))))
  ) then
    raise exception 'The cart has an item, quantity or option that is not in the catalog' using errcode = 'P0001';
  end if;

  select sum(p.price * l.quantity)
    into sub
    from jsonb_to_recordset(cart) as l(id text, quantity int, option text)
    join public.store_products p on p.id = l.id;

  insert into public.store_requests (request_number, user_id, subtotal, tax, total)
  values (
    'REQ-' || lpad((floor(random() * 900000) + 100000)::int::text, 6, '0'),
    uid, sub, round(sub * 0.08, 2), sub + round(sub * 0.08, 2)
  )
  returning * into req;

  insert into public.store_request_lines (request_id, product_id, name, unit_price, quantity, option)
  select req.id, p.id, p.name, p.price, l.quantity, l.option
    from jsonb_to_recordset(cart) as l(id text, quantity int, option text)
    join public.store_products p on p.id = l.id;

  update public.store_carts set lines = '[]'::jsonb, updated_at = now() where user_id = uid;
  return req;
end;
$$;

revoke all on function public.store_submit_request() from public, anon;
grant execute on function public.store_submit_request() to authenticated;

/* ---------- status updates and cleanup (pg_cron) ---------- */

-- Moves each open request one step along every ~15 seconds, so a visitor sees it change live.
create function public.store_advance_requests()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.store_requests
     set status = case status
                    when 'Submitted' then 'Approved'::public.store_request_status
                    when 'Approved'  then 'Ordered'::public.store_request_status
                    else 'Fulfilled'::public.store_request_status
                  end,
         status_changed_at = now()
   where status <> 'Fulfilled'
     and status_changed_at < now() - interval '15 seconds';
$$;
revoke all on function public.store_advance_requests() from public, anon, authenticated;

select cron.schedule('store-advance-requests', '5 seconds', 'select public.store_advance_requests()');

-- Anonymous visitors are kept for 7 days; deleting the user cascades to their cart and requests.
select cron.schedule(
  'store-cleanup-anonymous-users',
  '17 3 * * *',
  $$delete from auth.users where is_anonymous and created_at < now() - interval '7 days'$$
);

-- The 5-second job writes ~17,000 rows a day to pg_cron's run history; keep one day of it.
select cron.schedule(
  'cron-history-cleanup',
  '41 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '1 day'$$
);

/* ---------- realtime ---------- */

alter publication supabase_realtime add table public.store_requests;
