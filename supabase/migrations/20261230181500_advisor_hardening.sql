-- Advisor hardening:
-- 1. Add missing indexes on foreign keys (encrypted_print_logs.user_id, groups.created_by)
-- 2. Move internal RLS helper is_group_member into private schema (not exposed via PostgREST RPC)
-- 3. Switch create_spool_with_quotas & record_print_usage to SECURITY INVOKER (RLS still enforced)

create index if not exists idx_groups_created_by on public.groups (created_by);
create index if not exists idx_encrypted_print_logs_user_id on public.encrypted_print_logs (user_id);

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create or replace function private.is_group_member(p_group_id uuid)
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

revoke all on function private.is_group_member(uuid) from public;
grant execute on function private.is_group_member(uuid) to authenticated;

-- Re-point RLS policies to private.is_group_member
drop policy if exists groups_select_member on public.groups;
create policy groups_select_member on public.groups
  for select to authenticated using (private.is_group_member(id));

drop policy if exists groups_update_member on public.groups;
create policy groups_update_member on public.groups
  for update to authenticated
  using (private.is_group_member(id))
  with check (private.is_group_member(id));

drop policy if exists group_members_select_member on public.group_members;
create policy group_members_select_member on public.group_members
  for select to authenticated using (private.is_group_member(group_id));

drop policy if exists group_members_insert_self on public.group_members;
create policy group_members_insert_self on public.group_members
  for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_group_member(group_id));

drop policy if exists spools_select_member on public.spools;
create policy spools_select_member on public.spools
  for select to authenticated using (private.is_group_member(group_id));

drop policy if exists spools_insert_member on public.spools;
create policy spools_insert_member on public.spools
  for insert to authenticated with check (private.is_group_member(group_id));

drop policy if exists spools_update_member on public.spools;
create policy spools_update_member on public.spools
  for update to authenticated
  using (private.is_group_member(group_id))
  with check (private.is_group_member(group_id));

drop policy if exists spool_quotas_select_member on public.spool_quotas;
create policy spool_quotas_select_member on public.spool_quotas
  for select to authenticated using (private.is_group_member(group_id));

drop policy if exists spool_quotas_insert_member on public.spool_quotas;
create policy spool_quotas_insert_member on public.spool_quotas
  for insert to authenticated with check (private.is_group_member(group_id));

drop policy if exists spool_quotas_update_member on public.spool_quotas;
create policy spool_quotas_update_member on public.spool_quotas
  for update to authenticated
  using (private.is_group_member(group_id))
  with check (private.is_group_member(group_id));

drop policy if exists encrypted_print_logs_select_member on public.encrypted_print_logs;
create policy encrypted_print_logs_select_member on public.encrypted_print_logs
  for select to authenticated using (private.is_group_member(group_id));

drop policy if exists encrypted_print_logs_insert_member on public.encrypted_print_logs;
create policy encrypted_print_logs_insert_member on public.encrypted_print_logs
  for insert to authenticated
  with check (private.is_group_member(group_id) and user_id = (select auth.uid()));

-- Switch create_spool_with_quotas and record_print_usage to SECURITY INVOKER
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
    select 1 from public.spools s
    where s.id = p_spool_id and s.group_id = p_group_id
  ) then
    raise exception 'Bobina non trovata nel gruppo';
  end if;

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

drop function if exists public.is_group_member(uuid);
