-- SpoolSplit initial schema, strict RLS policies, and atomic RPC functions

create extension if not exists pgcrypto;

-- 1. Tables
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 80),
  invite_code text not null unique,
  kdf_salt text not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(trim(display_name)) between 1 and 60),
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.spools (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 80),
  material text not null check (char_length(trim(material)) between 1 and 40),
  color_hex text not null default '#F97316' check (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  initial_total_grams numeric(10, 2) not null check (initial_total_grams > 0),
  ace_slot smallint check (ace_slot between 1 and 4),
  low_threshold_grams numeric(10, 2) not null default 50.00 check (low_threshold_grams >= 0),
  archived boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists public.spool_quotas (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  spool_id uuid not null references public.spools(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  initial_grams numeric(10, 2) not null check (initial_grams >= 0),
  remaining_grams numeric(10, 2) not null,
  updated_at timestamptz not null default now(),
  unique (spool_id, user_id)
);

create table if not exists public.encrypted_print_logs (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  spool_id uuid not null references public.spools(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  status text not null check (status in ('completed', 'cancelled', 'manual_adjustment')),
  grams_deducted numeric(10, 2) not null,
  encrypted_payload text not null,
  nonce text not null,
  created_at timestamptz not null default now()
);

-- 2. Indexes for RLS & Query Performance
create index if not exists idx_group_members_user_id on public.group_members (user_id);
create index if not exists idx_spools_group_id on public.spools (group_id);
create index if not exists idx_spool_quotas_group_id on public.spool_quotas (group_id);
create index if not exists idx_spool_quotas_spool_id on public.spool_quotas (spool_id);
create index if not exists idx_spool_quotas_user_id on public.spool_quotas (user_id);
create index if not exists idx_encrypted_print_logs_group_created on public.encrypted_print_logs (group_id, created_at desc);
create index if not exists idx_encrypted_print_logs_spool_id on public.encrypted_print_logs (spool_id);

-- 3. Membership Helper (SECURITY DEFINER to avoid recursive RLS evaluation)
create or replace function public.is_group_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = (select auth.uid())
  );
$$;

revoke all on function public.is_group_member(uuid) from public;
grant execute on function public.is_group_member(uuid) to authenticated;

-- 4. Strict Row Level Security on ALL tables
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.spools enable row level security;
alter table public.spool_quotas enable row level security;
alter table public.encrypted_print_logs enable row level security;

-- groups policies
create policy groups_select_member on public.groups
  for select to authenticated
  using (public.is_group_member(id));

create policy groups_insert_owner on public.groups
  for insert to authenticated
  with check (created_by = (select auth.uid()));

create policy groups_update_member on public.groups
  for update to authenticated
  using (public.is_group_member(id))
  with check (public.is_group_member(id));

-- group_members policies
create policy group_members_select_member on public.group_members
  for select to authenticated
  using (public.is_group_member(group_id));

create policy group_members_insert_self on public.group_members
  for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_group_member(group_id));

create policy group_members_update_self on public.group_members
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- spools policies
create policy spools_select_member on public.spools
  for select to authenticated
  using (public.is_group_member(group_id));

create policy spools_insert_member on public.spools
  for insert to authenticated
  with check (public.is_group_member(group_id));

create policy spools_update_member on public.spools
  for update to authenticated
  using (public.is_group_member(group_id))
  with check (public.is_group_member(group_id));

-- spool_quotas policies
create policy spool_quotas_select_member on public.spool_quotas
  for select to authenticated
  using (public.is_group_member(group_id));

create policy spool_quotas_insert_member on public.spool_quotas
  for insert to authenticated
  with check (public.is_group_member(group_id));

create policy spool_quotas_update_member on public.spool_quotas
  for update to authenticated
  using (public.is_group_member(group_id))
  with check (public.is_group_member(group_id));

-- encrypted_print_logs policies
create policy encrypted_print_logs_select_member on public.encrypted_print_logs
  for select to authenticated
  using (public.is_group_member(group_id));

create policy encrypted_print_logs_insert_member on public.encrypted_print_logs
  for insert to authenticated
  with check (
    public.is_group_member(group_id)
    and user_id = (select auth.uid())
  );

-- 5. Atomic RPC Functions
create or replace function public.create_group_with_owner(
  p_name text,
  p_kdf_salt text,
  p_display_name text
)
returns public.groups
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_invite text;
  v_group public.groups;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  -- Generate an 8-character uppercase invite code
  v_invite := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.groups (name, invite_code, kdf_salt, created_by)
  values (trim(p_name), v_invite, p_kdf_salt, v_uid)
  returning * into v_group;

  insert into public.group_members (group_id, user_id, display_name, role)
  values (v_group.id, v_uid, trim(p_display_name), 'owner');

  return v_group;
end;
$$;

revoke all on function public.create_group_with_owner(text, text, text) from public;
grant execute on function public.create_group_with_owner(text, text, text) to authenticated;

create or replace function public.join_group_by_invite(
  p_invite_code text,
  p_display_name text
)
returns public.groups
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_group public.groups;
  v_spool record;
  v_allocated numeric(10, 2);
  v_unassigned numeric(10, 2);
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_group
  from public.groups
  where upper(invite_code) = upper(trim(p_invite_code));

  if not found then
    raise exception 'Codice invito non valido';
  end if;

  insert into public.group_members (group_id, user_id, display_name, role)
  values (v_group.id, v_uid, trim(p_display_name), 'member')
  on conflict (group_id, user_id) do update
    set display_name = excluded.display_name;

  -- Provision remaining unassigned quota on existing group spools for the joining friend
  for v_spool in
    select s.id, s.initial_total_grams
    from public.spools s
    where s.group_id = v_group.id
  loop
    if not exists (
      select 1 from public.spool_quotas sq
      where sq.spool_id = v_spool.id and sq.user_id = v_uid
    ) then
      select coalesce(sum(sq.initial_grams), 0)
      into v_allocated
      from public.spool_quotas sq
      where sq.spool_id = v_spool.id;

      v_unassigned := greatest(0, v_spool.initial_total_grams - v_allocated);

      insert into public.spool_quotas (group_id, spool_id, user_id, initial_grams, remaining_grams)
      values (v_group.id, v_spool.id, v_uid, v_unassigned, v_unassigned);
    end if;
  end loop;

  return v_group;
end;
$$;

revoke all on function public.join_group_by_invite(text, text) from public;
grant execute on function public.join_group_by_invite(text, text) to authenticated;

create or replace function public.create_spool_with_quotas(
  p_group_id uuid,
  p_name text,
  p_material text,
  p_color_hex text,
  p_initial_total_grams numeric,
  p_ace_slot smallint,
  p_low_threshold_grams numeric,
  p_quotas jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_spool_id uuid;
  v_item jsonb;
  v_target_user uuid;
  v_grams numeric(10, 2);
begin
  if v_uid is null or not public.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  insert into public.spools (
    group_id, name, material, color_hex, initial_total_grams, ace_slot, low_threshold_grams
  )
  values (
    p_group_id, trim(p_name), trim(p_material), upper(trim(p_color_hex)),
    p_initial_total_grams, p_ace_slot, p_low_threshold_grams
  )
  returning id into v_spool_id;

  for v_item in select * from jsonb_array_elements(p_quotas)
  loop
    v_target_user := (v_item ->> 'user_id')::uuid;
    v_grams := (v_item ->> 'initial_grams')::numeric(10, 2);

    if not exists (
      select 1 from public.group_members gm
      where gm.group_id = p_group_id and gm.user_id = v_target_user
    ) then
      raise exception 'Utente quota non appartiene al gruppo';
    end if;

    insert into public.spool_quotas (group_id, spool_id, user_id, initial_grams, remaining_grams)
    values (p_group_id, v_spool_id, v_target_user, v_grams, v_grams);
  end loop;

  return v_spool_id;
end;
$$;

revoke all on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb) from public;
grant execute on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb) to authenticated;

create or replace function public.record_print_usage(
  p_log_id uuid,
  p_group_id uuid,
  p_spool_id uuid,
  p_status text,
  p_grams_deducted numeric,
  p_encrypted_payload text,
  p_nonce text,
  p_deductions jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_item jsonb;
  v_target_user uuid;
  v_grams numeric(10, 2);
  v_quota_id uuid;
begin
  if v_uid is null or not public.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  if not exists (
    select 1 from public.spools s
    where s.id = p_spool_id and s.group_id = p_group_id
  ) then
    raise exception 'Bobina non trovata nel gruppo';
  end if;

  -- Idempotency guard for offline queue retries
  if exists (select 1 from public.encrypted_print_logs where id = p_log_id) then
    return jsonb_build_object('already_applied', true, 'log_id', p_log_id);
  end if;

  insert into public.encrypted_print_logs (
    id, group_id, spool_id, user_id, status, grams_deducted, encrypted_payload, nonce
  )
  values (
    p_log_id, p_group_id, p_spool_id, v_uid, p_status, p_grams_deducted, p_encrypted_payload, p_nonce
  );

  for v_item in select * from jsonb_array_elements(p_deductions)
  loop
    v_target_user := (v_item ->> 'user_id')::uuid;
    v_grams := (v_item ->> 'grams')::numeric(10, 2);

    select id into v_quota_id
    from public.spool_quotas
    where spool_id = p_spool_id and user_id = v_target_user
    for update;

    if found then
      update public.spool_quotas
      set remaining_grams = remaining_grams - v_grams,
          updated_at = now()
      where id = v_quota_id;
    else
      insert into public.spool_quotas (group_id, spool_id, user_id, initial_grams, remaining_grams)
      values (p_group_id, p_spool_id, v_target_user, 0, -v_grams);
    end if;
  end loop;

  update public.spools
  set updated_at = now()
  where id = p_spool_id;

  return jsonb_build_object('already_applied', false, 'log_id', p_log_id);
end;
$$;

revoke all on function public.record_print_usage(uuid, uuid, uuid, text, numeric, text, text, jsonb) from public;
grant execute on function public.record_print_usage(uuid, uuid, uuid, text, numeric, text, text, jsonb) to authenticated;
