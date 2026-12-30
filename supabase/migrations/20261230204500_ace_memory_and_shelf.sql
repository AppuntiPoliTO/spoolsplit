-- Migration: ACE Pro memory, Shelf (removed spools with remaining filament), and connected printer snapshot

-- 1. Extend spools with ACE SKU, last_ace_slot memory, and source
alter table public.spools
  add column if not exists ace_sku text,
  add column if not exists last_ace_slot smallint check (last_ace_slot between 1 and 4),
  add column if not exists source text not null default 'manual' check (source in ('manual', 'ace_auto'));

-- 2. Extend groups with live connected printer & ACE Pro snapshot (safe for web PWA, zero tokens)
alter table public.groups
  add column if not exists connected_printer_name text,
  add column if not exists connected_printer_online boolean not null default false,
  add column if not exists ace_slots_snapshot jsonb not null default '[]'::jsonb;

-- 3. Drop old 8-arg create_spool_with_quotas overload before creating updated 10-arg version
drop function if exists public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb);

create or replace function public.create_spool_with_quotas(
  p_group_id uuid,
  p_name text,
  p_material text,
  p_color_hex text,
  p_initial_total_grams numeric,
  p_ace_slot smallint,
  p_low_threshold_grams numeric,
  p_quotas jsonb,
  p_ace_sku text default null,
  p_source text default 'manual'
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_spool_id uuid;
  v_item jsonb;
  v_target_user uuid;
  v_grams numeric(10, 2);
begin
  if v_uid is null or not private.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  -- If mounting directly to an ACE slot, move any existing spool in that slot to Shelf without losing its quotas
  if p_ace_slot is not null then
    update public.spools
    set last_ace_slot = p_ace_slot,
        ace_slot = null,
        updated_at = now()
    where group_id = p_group_id
      and ace_slot = p_ace_slot
      and archived = false;
  end if;

  insert into public.spools (
    group_id, name, material, color_hex, initial_total_grams,
    ace_slot, last_ace_slot, low_threshold_grams, ace_sku, source
  )
  values (
    p_group_id, trim(p_name), trim(p_material), upper(trim(p_color_hex)),
    p_initial_total_grams, p_ace_slot, p_ace_slot, p_low_threshold_grams,
    nullif(trim(coalesce(p_ace_sku, '')), ''), coalesce(nullif(trim(p_source), ''), 'manual')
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

revoke all on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text) from public;
grant execute on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text) to authenticated;

-- 4. RPC to move a spool cleanly between ACE Pro slot (1..4) and Shelf (NULL), avoiding slot collisions
create or replace function public.move_spool_slot(
  p_spool_id uuid,
  p_new_ace_slot smallint default null
)
returns public.spools
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_spool public.spools;
begin
  select * into v_spool
  from public.spools
  where id = p_spool_id;

  if not found then
    raise exception 'Bobina non trovata';
  end if;

  if v_uid is null or not private.is_group_member(v_spool.group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  if p_new_ace_slot is not null and (p_new_ace_slot < 1 or p_new_ace_slot > 4) then
    raise exception 'Slot ACE Pro non valido (1..4)';
  end if;

  -- If mounting to an occupied ACE slot, move the previous occupant to Shelf cleanly
  if p_new_ace_slot is not null then
    update public.spools
    set last_ace_slot = p_new_ace_slot,
        ace_slot = null,
        updated_at = now()
    where group_id = v_spool.group_id
      and ace_slot = p_new_ace_slot
      and id <> p_spool_id
      and archived = false;
  end if;

  update public.spools
  set last_ace_slot = coalesce(p_new_ace_slot, v_spool.ace_slot, v_spool.last_ace_slot),
      ace_slot = p_new_ace_slot,
      archived = case when p_new_ace_slot is not null then false else archived end,
      updated_at = now()
  where id = p_spool_id
  returning * into v_spool;

  return v_spool;
end;
$$;

revoke all on function public.move_spool_slot(uuid, smallint) from public;
grant execute on function public.move_spool_slot(uuid, smallint) to authenticated;

-- 5. RPC to publish connected printer + ACE Pro slots snapshot on the group (for Desktop & Web PWA)
create or replace function public.update_group_printer_status(
  p_group_id uuid,
  p_printer_name text,
  p_online boolean,
  p_ace_slots jsonb default '[]'::jsonb
)
returns public.groups
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_group public.groups;
begin
  if v_uid is null or not private.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  update public.groups
  set connected_printer_name = nullif(trim(coalesce(p_printer_name, '')), ''),
      connected_printer_online = coalesce(p_online, false),
      ace_slots_snapshot = coalesce(p_ace_slots, '[]'::jsonb)
  where id = p_group_id
  returning * into v_group;

  return v_group;
end;
$$;

revoke all on function public.update_group_printer_status(uuid, text, boolean, jsonb) from public;
grant execute on function public.update_group_printer_status(uuid, text, boolean, jsonb) to authenticated;

-- 6. Enable Realtime on public.groups so Web PWA reflects connected printer & ACE updates live
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'groups'
  ) then
    alter publication supabase_realtime add table public.groups;
  end if;
end $$;
