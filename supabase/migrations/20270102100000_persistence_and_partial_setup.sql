-- Migration: E2EE key canary verification, partial/scale initial spool setup, full editing & calibration

-- 1. Key canary columns on groups for passphrase verification
alter table public.groups
  add column if not exists key_canary text,
  add column if not exists key_canary_nonce text;

create or replace function public.set_group_key_canary(
  p_group_id uuid,
  p_canary text,
  p_nonce text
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

  if nullif(trim(coalesce(p_canary, '')), '') is null
     or nullif(trim(coalesce(p_nonce, '')), '') is null then
    raise exception 'Canary E2EE non valido';
  end if;

  update public.groups
  set key_canary = coalesce(nullif(key_canary, ''), p_canary),
      key_canary_nonce = coalesce(nullif(key_canary_nonce, ''), p_nonce)
  where id = p_group_id
  returning * into v_group;

  if not found then
    raise exception 'Gruppo non trovato';
  end if;

  return v_group;
end;
$$;

revoke all on function public.set_group_key_canary(uuid, text, text) from public;
grant execute on function public.set_group_key_canary(uuid, text, text) to authenticated;

-- 2. Partial setup & late-joiner reserved remaining columns on spools
-- NULL means legacy spool (pre-migration): late joiner gets unassigned nominal balance.
-- NOT NULL (>= 0) means explicit remaining grams reserved for the partner (even when 0).
alter table public.spools
  add column if not exists needs_setup boolean not null default false,
  add column if not exists partner_reserved_remaining numeric(10, 2) default null
    check (partner_reserved_remaining is null or partner_reserved_remaining >= 0);

-- 3. Drop old 10-arg create_spool_with_quotas overload before creating 12-arg version
drop function if exists public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text);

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
  p_partner_reserved_remaining numeric default null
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
    needs_setup, partner_reserved_remaining
  )
  values (
    p_group_id, trim(p_name), trim(p_material), upper(trim(p_color_hex)),
    p_initial_total_grams, p_ace_slot, p_ace_slot, greatest(0, coalesce(p_low_threshold_grams, 50)),
    nullif(trim(coalesce(p_ace_sku, '')), ''), coalesce(nullif(trim(p_source), ''), 'manual'),
    coalesce(p_needs_setup, false),
    case
      when p_partner_reserved_remaining is null then null
      else greatest(0, p_partner_reserved_remaining)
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

revoke all on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text, boolean, numeric) from public;
grant execute on function public.create_spool_with_quotas(uuid, text, text, text, numeric, smallint, numeric, jsonb, text, text, boolean, numeric) to authenticated;

-- 4. Update join_group_by_invite to honor partner_reserved_remaining for partially used spools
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
  v_initial_rem numeric(10, 2);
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
    select s.id, s.initial_total_grams, s.partner_reserved_remaining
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
      v_initial_rem := case
        when v_spool.partner_reserved_remaining is not null
          then least(v_unassigned, greatest(0, v_spool.partner_reserved_remaining))
        else v_unassigned
      end;

      insert into public.spool_quotas (group_id, spool_id, user_id, initial_grams, remaining_grams)
      values (v_group.id, v_spool.id, v_uid, v_unassigned, v_initial_rem);
    end if;
  end loop;

  return v_group;
end;
$$;

revoke all on function public.join_group_by_invite(text, text) from public;
grant execute on function public.join_group_by_invite(text, text) to authenticated;

-- 5. RPC to edit full spool details (name, material, color, nominal grams, threshold, setup state)
create or replace function public.update_spool_details(
  p_spool_id uuid,
  p_name text,
  p_material text,
  p_color_hex text,
  p_initial_total_grams numeric,
  p_low_threshold_grams numeric,
  p_needs_setup boolean default false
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

  update public.spools
  set name = trim(p_name),
      material = trim(p_material),
      color_hex = upper(trim(p_color_hex)),
      initial_total_grams = p_initial_total_grams,
      low_threshold_grams = greatest(0, coalesce(p_low_threshold_grams, 50)),
      needs_setup = coalesce(p_needs_setup, false),
      updated_at = now()
  where id = p_spool_id
  returning * into v_spool;

  return v_spool;
end;
$$;

revoke all on function public.update_spool_details(uuid, text, text, text, numeric, numeric, boolean) from public;
grant execute on function public.update_spool_details(uuid, text, text, text, numeric, numeric, boolean) to authenticated;

-- 6. RPC to atomically calibrate per-user quotas (partial/scale setup) and log E2EE calibration audit
create or replace function public.calibrate_spool_quotas(
  p_spool_id uuid,
  p_new_quotas jsonb,
  p_partner_reserved_remaining numeric default null,
  p_needs_setup boolean default false,
  p_log_id uuid default null,
  p_encrypted_payload text default null,
  p_nonce text default null
)
returns public.spools
language plpgsql
security definer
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
      set initial_grams = coalesce(v_initial, public.spool_quotas.initial_grams),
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

revoke all on function public.calibrate_spool_quotas(uuid, jsonb, numeric, boolean, uuid, text, text) from public;
grant execute on function public.calibrate_spool_quotas(uuid, jsonb, numeric, boolean, uuid, text, text) to authenticated;
