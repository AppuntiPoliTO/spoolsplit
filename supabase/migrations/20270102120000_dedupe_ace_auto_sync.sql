-- Make ACE Pro auto-spool creation idempotent per group + slot and serialize concurrent sync calls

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
    needs_setup, partner_reserved_remaining
  )
  values (
    p_group_id, trim(p_name), trim(p_material), upper(trim(p_color_hex)),
    p_initial_total_grams, p_ace_slot, p_ace_slot, greatest(0, coalesce(p_low_threshold_grams, 50)),
    v_sku, v_source,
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
