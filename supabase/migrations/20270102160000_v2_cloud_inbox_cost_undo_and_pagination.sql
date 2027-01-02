-- Non-destructive v2 migration:
-- 1. Shared Cloud Inbox state on groups (dismissed_cloud_ids, history_since_ts)
-- 2. Optional spool cost_eur tracking on spools
-- 3. Fix calibrate_spool_quotas to preserve initial_grams when recalibrating existing spools
-- 4. Atomic undo_print_log RPC + cloud_project_id index for fast non-200-capped reconciliation

-- 1. Shared Cloud Inbox columns & RPCs on public.groups
alter table public.groups
  add column if not exists dismissed_cloud_ids text[] not null default '{}',
  add column if not exists history_since_ts bigint not null default 1796922045;

create or replace function public.dismiss_cloud_project(
  p_group_id uuid,
  p_project_id text
)
returns public.groups
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_pid text := nullif(trim(coalesce(p_project_id, '')), '');
  v_group public.groups;
begin
  if v_uid is null or not private.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  if v_pid is null then
    raise exception 'ID progetto Cloud non valido';
  end if;

  update public.groups
  set dismissed_cloud_ids = case
    when v_pid = any(dismissed_cloud_ids) then dismissed_cloud_ids
    else array_append(dismissed_cloud_ids, v_pid)
  end
  where id = p_group_id
  returning * into v_group;

  if not found then
    raise exception 'Gruppo non trovato';
  end if;

  return v_group;
end;
$$;

revoke all on function public.dismiss_cloud_project(uuid, text) from public;
grant execute on function public.dismiss_cloud_project(uuid, text) to authenticated;

create or replace function public.set_group_history_since(
  p_group_id uuid,
  p_since_ts bigint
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

  if p_since_ts is null or p_since_ts < 0 then
    raise exception 'Timestamp storico non valido';
  end if;

  update public.groups
  set history_since_ts = p_since_ts
  where id = p_group_id
  returning * into v_group;

  if not found then
    raise exception 'Gruppo non trovato';
  end if;

  return v_group;
end;
$$;

revoke all on function public.set_group_history_since(uuid, bigint) from public;
grant execute on function public.set_group_history_since(uuid, bigint) to authenticated;

-- 2. Optional cost_eur on public.spools
alter table public.spools
  add column if not exists cost_eur numeric(10, 2) default null
    check (cost_eur is null or cost_eur >= 0);

drop function if exists public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text, boolean, numeric);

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
  p_source text default 'manual',
  p_needs_setup boolean default false,
  p_partner_reserved_remaining numeric default null,
  p_cost_eur numeric default null
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_spool_id uuid;
  v_existing_id uuid;
  v_source text := coalesce(nullif(trim(p_source), ''), 'manual');
  v_sku text := nullif(trim(coalesce(p_ace_sku, '')), '');
  v_item jsonb;
  v_target_user uuid;
  v_initial_grams numeric(10, 2);
  v_remaining_grams numeric(10, 2);
begin
  if v_uid is null or not private.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  if p_initial_total_grams is null or p_initial_total_grams <= 0 then
    raise exception 'Peso nominale bobina non valido';
  end if;

  if p_ace_slot is not null and (p_ace_slot < 1 or p_ace_slot > 4) then
    raise exception 'Slot ACE Pro non valido (1..4)';
  end if;

  if p_cost_eur is not null and p_cost_eur < 0 then
    raise exception 'Costo bobina non valido';
  end if;

  -- Serialize concurrent spool creation/slot moves within the same group
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_group_id::text || ':ace_sync', 0)
  );

  -- Idempotency guard for concurrent ACE Pro auto-discovery on the same slot + filament
  if v_source = 'ace_auto' and p_ace_slot is not null then
    select s.id
    into v_existing_id
    from public.spools s
    where s.group_id = p_group_id
      and s.archived = false
      and s.ace_slot = p_ace_slot
      and (
        (v_sku is not null and lower(coalesce(s.ace_sku, '')) = lower(v_sku))
        or (
          lower(trim(s.material)) = lower(trim(p_material))
          and upper(trim(s.color_hex)) = upper(trim(p_color_hex))
        )
      )
    limit 1;

    if v_existing_id is not null then
      return v_existing_id;
    end if;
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
    ace_slot, last_ace_slot, low_threshold_grams, ace_sku, source,
    needs_setup, partner_reserved_remaining, cost_eur
  )
  values (
    p_group_id, trim(p_name), trim(p_material), upper(trim(p_color_hex)),
    p_initial_total_grams, p_ace_slot, p_ace_slot, greatest(0, coalesce(p_low_threshold_grams, 50)),
    v_sku, v_source,
    coalesce(p_needs_setup, false),
    case
      when p_partner_reserved_remaining is null then null
      else greatest(0, p_partner_reserved_remaining)
    end,
    case
      when p_cost_eur is null then null
      else round(p_cost_eur, 2)
    end
  )
  returning id into v_spool_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_quotas, '[]'::jsonb))
  loop
    v_target_user := (v_item ->> 'user_id')::uuid;
    v_initial_grams := greatest(0, (v_item ->> 'initial_grams')::numeric(10, 2));
    v_remaining_grams := coalesce((v_item ->> 'remaining_grams')::numeric(10, 2), v_initial_grams);

    if not exists (
      select 1 from public.group_members gm
      where gm.group_id = p_group_id and gm.user_id = v_target_user
    ) then
      raise exception 'Utente quota non appartiene al gruppo';
    end if;

    insert into public.spool_quotas (group_id, spool_id, user_id, initial_grams, remaining_grams)
    values (p_group_id, v_spool_id, v_target_user, v_initial_grams, v_remaining_grams);
  end loop;

  return v_spool_id;
end;
$$;

revoke all on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text, boolean, numeric, numeric) from public;
grant execute on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text, boolean, numeric, numeric) to authenticated;

drop function if exists public.update_spool_details(uuid, text, text, text, numeric, numeric, boolean);

create or replace function public.update_spool_details(
  p_spool_id uuid,
  p_name text,
  p_material text,
  p_color_hex text,
  p_initial_total_grams numeric,
  p_low_threshold_grams numeric,
  p_needs_setup boolean default false,
  p_cost_eur numeric default null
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

  if p_initial_total_grams is null or p_initial_total_grams <= 0 then
    raise exception 'Peso nominale bobina non valido';
  end if;

  if p_cost_eur is not null and p_cost_eur < 0 then
    raise exception 'Costo bobina non valido';
  end if;

  update public.spools
  set name = trim(p_name),
      material = trim(p_material),
      color_hex = upper(trim(p_color_hex)),
      initial_total_grams = p_initial_total_grams,
      low_threshold_grams = greatest(0, coalesce(p_low_threshold_grams, 50)),
      needs_setup = coalesce(p_needs_setup, false),
      cost_eur = case
        when p_cost_eur is null then null
        else round(p_cost_eur, 2)
      end,
      updated_at = now()
  where id = p_spool_id
  returning * into v_spool;

  return v_spool;
end;
$$;

revoke all on function public.update_spool_details(uuid, text, text, text, numeric, numeric, boolean, numeric) from public;
grant execute on function public.update_spool_details(uuid, text, text, text, numeric, numeric, boolean, numeric) to authenticated;

-- 3. Fix calibrate_spool_quotas to preserve initial_grams when recalibrating existing spools
drop function if exists public.calibrate_spool_quotas(uuid, jsonb, numeric, boolean, uuid, text, text);

create or replace function public.calibrate_spool_quotas(
  p_spool_id uuid,
  p_new_quotas jsonb,
  p_partner_reserved_remaining numeric default null,
  p_needs_setup boolean default false,
  p_log_id uuid default null,
  p_encrypted_payload text default null,
  p_nonce text default null,
  p_preserve_initial boolean default true
)
returns public.spools
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_spool public.spools;
  v_item jsonb;
  v_target_user uuid;
  v_remaining numeric(10, 2);
  v_initial numeric(10, 2);
  v_prev_total numeric(10, 2);
  v_new_total numeric(10, 2);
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

  select coalesce(sum(sq.remaining_grams), 0)
  into v_prev_total
  from public.spool_quotas sq
  where sq.spool_id = p_spool_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_new_quotas, '[]'::jsonb))
  loop
    v_target_user := (v_item ->> 'user_id')::uuid;
    v_remaining := (v_item ->> 'remaining_grams')::numeric(10, 2);
    v_initial := case
      when v_item ? 'initial_grams' and (v_item ->> 'initial_grams') is not null
        then greatest(0, (v_item ->> 'initial_grams')::numeric(10, 2))
      else null
    end;

    if not exists (
      select 1 from public.group_members gm
      where gm.group_id = v_spool.group_id and gm.user_id = v_target_user
    ) then
      raise exception 'Utente quota non appartiene al gruppo';
    end if;

    insert into public.spool_quotas (group_id, spool_id, user_id, initial_grams, remaining_grams)
    values (
      v_spool.group_id,
      p_spool_id,
      v_target_user,
      coalesce(v_initial, greatest(0, v_remaining)),
      v_remaining
    )
    on conflict (spool_id, user_id) do update
      set initial_grams = case
            when coalesce(p_preserve_initial, true) then public.spool_quotas.initial_grams
            else coalesce(v_initial, public.spool_quotas.initial_grams)
          end,
          remaining_grams = excluded.remaining_grams,
          updated_at = now();
  end loop;

  select coalesce(sum(sq.remaining_grams), 0)
  into v_new_total
  from public.spool_quotas sq
  where sq.spool_id = p_spool_id;

  update public.spools
  set partner_reserved_remaining = case
        when p_partner_reserved_remaining is null then null
        else greatest(0, p_partner_reserved_remaining)
      end,
      needs_setup = coalesce(p_needs_setup, false),
      updated_at = now()
  where id = p_spool_id
  returning * into v_spool;

  if p_log_id is not null
     and nullif(trim(coalesce(p_encrypted_payload, '')), '') is not null
     and nullif(trim(coalesce(p_nonce, '')), '') is not null then
    if not exists (select 1 from public.encrypted_print_logs where id = p_log_id) then
      insert into public.encrypted_print_logs (
        id, group_id, spool_id, user_id, status, grams_deducted, encrypted_payload, nonce
      )
      values (
        p_log_id,
        v_spool.group_id,
        p_spool_id,
        v_uid,
        'manual_adjustment',
        round(coalesce(v_prev_total - v_new_total, 0), 2),
        p_encrypted_payload,
        p_nonce
      );
    end if;
  end if;

  return v_spool;
end;
$$;

revoke all on function public.calibrate_spool_quotas(uuid, jsonb, numeric, boolean, uuid, text, text, boolean) from public;
grant execute on function public.calibrate_spool_quotas(uuid, jsonb, numeric, boolean, uuid, text, text, boolean) to authenticated;

-- 4. Undo support & Cloud project index on public.encrypted_print_logs
alter table public.encrypted_print_logs
  add column if not exists reverted_log_id uuid references public.encrypted_print_logs(id) on delete set null;

create unique index if not exists uq_encrypted_print_logs_single_revert
  on public.encrypted_print_logs (reverted_log_id)
  where reverted_log_id is not null;

create index if not exists idx_encrypted_print_logs_group_cloud_project
  on public.encrypted_print_logs (group_id, cloud_project_id)
  where cloud_project_id is not null;

create or replace function public.undo_print_log(
  p_undo_log_id uuid,
  p_target_log_id uuid,
  p_group_id uuid,
  p_spool_id uuid,
  p_grams_delta numeric,
  p_encrypted_payload text,
  p_nonce text,
  p_reverse_deductions jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_item jsonb;
  v_target_user uuid;
  v_grams numeric(10, 2);
  v_quota_id uuid;
begin
  if v_uid is null or not private.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  if not exists (
    select 1
    from public.encrypted_print_logs target
    where target.id = p_target_log_id
      and target.group_id = p_group_id
      and target.spool_id = p_spool_id
  ) then
    raise exception 'Log da annullare non trovato nel gruppo';
  end if;

  if exists (select 1 from public.encrypted_print_logs where id = p_undo_log_id) then
    return jsonb_build_object('already_reverted', true, 'undo_log_id', p_undo_log_id);
  end if;

  if exists (select 1 from public.encrypted_print_logs where reverted_log_id = p_target_log_id) then
    return jsonb_build_object('already_reverted', true, 'target_log_id', p_target_log_id);
  end if;

  begin
    insert into public.encrypted_print_logs (
      id, group_id, spool_id, user_id, status, grams_deducted, encrypted_payload, nonce, reverted_log_id
    )
    values (
      p_undo_log_id, p_group_id, p_spool_id, v_uid, 'manual_adjustment',
      round(coalesce(p_grams_delta, 0), 2), p_encrypted_payload, p_nonce, p_target_log_id
    );
  exception
    when unique_violation then
      return jsonb_build_object('already_reverted', true, 'target_log_id', p_target_log_id);
  end;

  for v_item in select * from jsonb_array_elements(coalesce(p_reverse_deductions, '[]'::jsonb))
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

  return jsonb_build_object('already_reverted', false, 'undo_log_id', p_undo_log_id);
end;
$$;

revoke all on function public.undo_print_log(uuid, uuid, uuid, uuid, numeric, text, text, jsonb) from public;
grant execute on function public.undo_print_log(uuid, uuid, uuid, uuid, numeric, text, text, jsonb) to authenticated;
