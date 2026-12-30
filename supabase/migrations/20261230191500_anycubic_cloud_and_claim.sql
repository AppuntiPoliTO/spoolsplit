-- Migration: Anycubic Cloud shared E2EE token, active_print_claim, and cloud_project_id idempotency

-- 1. Encrypted Anycubic Cloud token + printer selection on groups
alter table public.groups
  add column if not exists encrypted_anycubic_token text,
  add column if not exists anycubic_token_nonce text,
  add column if not exists anycubic_token_updated_at timestamptz,
  add column if not exists selected_printer_id text;

-- 2. Cloud project idempotency key on encrypted_print_logs
-- Including spool_id allows multi-spool ACE Pro jobs while preventing 2-PC double-charging per spool.
alter table public.encrypted_print_logs
  add column if not exists cloud_project_id text;

create unique index if not exists uq_encrypted_print_logs_group_spool_cloud_project
  on public.encrypted_print_logs (group_id, spool_id, cloud_project_id)
  where cloud_project_id is not null;

-- 3. Active print claim shared between the two friends' PCs
create table if not exists public.active_print_claim (
  group_id uuid primary key references public.groups(id) on delete cascade,
  cloud_project_id text,
  filename text,
  claimed_by_user_id uuid not null references auth.users(id),
  split_mode text not null default 'owner' check (split_mode in ('owner', 'shared_50_50')),
  updated_at timestamptz not null default now()
);

create index if not exists idx_active_print_claim_claimed_by
  on public.active_print_claim (claimed_by_user_id);

alter table public.active_print_claim enable row level security;

grant select, insert, update on table public.active_print_claim to authenticated;

create policy active_print_claim_select_member on public.active_print_claim
  for select to authenticated
  using (private.is_group_member(group_id));

create policy active_print_claim_insert_member on public.active_print_claim
  for insert to authenticated
  with check (private.is_group_member(group_id));

create policy active_print_claim_update_member on public.active_print_claim
  for update to authenticated
  using (private.is_group_member(group_id))
  with check (private.is_group_member(group_id));

-- 4. Drop old 8-arg record_print_usage overload cleanly before replacing with 9-arg idempotent version
drop function if exists public.record_print_usage(uuid, uuid, uuid, text, numeric, text, text, jsonb);

create or replace function public.record_print_usage(
  p_log_id uuid,
  p_group_id uuid,
  p_spool_id uuid,
  p_status text,
  p_grams_deducted numeric,
  p_encrypted_payload text,
  p_nonce text,
  p_deductions jsonb,
  p_cloud_project_id text default null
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

  if p_cloud_project_id is not null and exists (
    select 1
    from public.encrypted_print_logs epl
    where epl.group_id = p_group_id
      and epl.spool_id = p_spool_id
      and epl.cloud_project_id = p_cloud_project_id
  ) then
    return jsonb_build_object('already_applied', true, 'log_id', p_log_id);
  end if;

  begin
    insert into public.encrypted_print_logs (
      id, group_id, spool_id, user_id, status, grams_deducted, encrypted_payload, nonce, cloud_project_id
    )
    values (
      p_log_id, p_group_id, p_spool_id, v_uid, p_status, p_grams_deducted, p_encrypted_payload, p_nonce, p_cloud_project_id
    );
  exception
    when unique_violation then
      return jsonb_build_object('already_applied', true, 'log_id', p_log_id);
  end;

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

revoke all on function public.record_print_usage(uuid, uuid, uuid, text, numeric, text, text, jsonb, text) from public;
grant execute on function public.record_print_usage(uuid, uuid, uuid, text, numeric, text, text, jsonb, text) to authenticated;

-- 5. RPC to store encrypted Anycubic Cloud token & selected printer for the group
create or replace function public.upsert_group_anycubic_token(
  p_group_id uuid,
  p_encrypted_token text,
  p_nonce text,
  p_selected_printer_id text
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
  set encrypted_anycubic_token = coalesce(p_encrypted_token, encrypted_anycubic_token),
      anycubic_token_nonce = coalesce(p_nonce, anycubic_token_nonce),
      anycubic_token_updated_at = case
        when p_encrypted_token is not null then now()
        else anycubic_token_updated_at
      end,
      selected_printer_id = p_selected_printer_id
  where id = p_group_id
  returning * into v_group;

  if not found then
    raise exception 'Gruppo non trovato';
  end if;

  return v_group;
end;
$$;

revoke all on function public.upsert_group_anycubic_token(uuid, text, text, text) from public;
grant execute on function public.upsert_group_anycubic_token(uuid, text, text, text) to authenticated;

-- 6. RPC to claim the active print owner or 50/50 split between the 2 PCs
create or replace function public.upsert_active_print_claim(
  p_group_id uuid,
  p_cloud_project_id text,
  p_filename text,
  p_claimed_by_user_id uuid,
  p_split_mode text
)
returns public.active_print_claim
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_claim public.active_print_claim;
begin
  if v_uid is null or not private.is_group_member(p_group_id) then
    raise exception 'Non autorizzato per questo gruppo';
  end if;

  if not exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group_id and gm.user_id = p_claimed_by_user_id
  ) then
    raise exception 'Utente claim non appartiene al gruppo';
  end if;

  insert into public.active_print_claim (
    group_id, cloud_project_id, filename, claimed_by_user_id, split_mode, updated_at
  )
  values (
    p_group_id, p_cloud_project_id, p_filename, p_claimed_by_user_id, p_split_mode, now()
  )
  on conflict (group_id) do update
    set cloud_project_id = coalesce(excluded.cloud_project_id, public.active_print_claim.cloud_project_id),
        filename = coalesce(excluded.filename, public.active_print_claim.filename),
        claimed_by_user_id = excluded.claimed_by_user_id,
        split_mode = excluded.split_mode,
        updated_at = now()
  returning * into v_claim;

  return v_claim;
end;
$$;

revoke all on function public.upsert_active_print_claim(uuid, text, text, uuid, text) from public;
grant execute on function public.upsert_active_print_claim(uuid, text, text, uuid, text) to authenticated;
