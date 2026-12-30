-- Migration: Live print telemetry columns on active_print_claim + Supabase Realtime publication

-- 1. Live telemetry columns on active_print_claim
alter table public.active_print_claim
  add column if not exists status text not null default 'idle'
    check (status in ('idle', 'printing', 'paused', 'completed', 'cancelled')),
  add column if not exists progress_percent numeric(5, 2) not null default 0,
  add column if not exists current_layer integer not null default 0,
  add column if not exists total_layers integer not null default 0,
  add column if not exists grams_used_so_far numeric(10, 2) not null default 0,
  add column if not exists estimated_total_grams numeric(10, 2) not null default 0,
  add column if not exists spool_id uuid references public.spools(id) on delete set null;

create index if not exists idx_active_print_claim_spool_id
  on public.active_print_claim (spool_id);

-- 2. RPC for throttled live telemetry updates from desktop without overwriting mobile claim
create or replace function public.update_active_print_telemetry(
  p_group_id uuid,
  p_cloud_project_id text,
  p_filename text,
  p_status text,
  p_progress_percent numeric,
  p_current_layer integer,
  p_total_layers integer,
  p_grams_used_so_far numeric,
  p_estimated_total_grams numeric,
  p_spool_id uuid default null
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

  insert into public.active_print_claim (
    group_id,
    cloud_project_id,
    filename,
    claimed_by_user_id,
    split_mode,
    status,
    progress_percent,
    current_layer,
    total_layers,
    grams_used_so_far,
    estimated_total_grams,
    spool_id,
    updated_at
  )
  values (
    p_group_id,
    p_cloud_project_id,
    p_filename,
    v_uid,
    'owner',
    p_status,
    p_progress_percent,
    p_current_layer,
    p_total_layers,
    p_grams_used_so_far,
    p_estimated_total_grams,
    p_spool_id,
    now()
  )
  on conflict (group_id) do update
    set cloud_project_id = coalesce(excluded.cloud_project_id, public.active_print_claim.cloud_project_id),
        filename = coalesce(excluded.filename, public.active_print_claim.filename),
        status = excluded.status,
        progress_percent = excluded.progress_percent,
        current_layer = excluded.current_layer,
        total_layers = excluded.total_layers,
        grams_used_so_far = excluded.grams_used_so_far,
        estimated_total_grams = excluded.estimated_total_grams,
        spool_id = coalesce(excluded.spool_id, public.active_print_claim.spool_id),
        updated_at = now()
  returning * into v_claim;

  return v_claim;
end;
$$;

revoke all on function public.update_active_print_telemetry(uuid, text, text, text, numeric, integer, integer, numeric, numeric, uuid) from public;
grant execute on function public.update_active_print_telemetry(uuid, text, text, text, numeric, integer, integer, numeric, numeric, uuid) to authenticated;

-- 3. Enable Supabase Realtime on live inventory, claim, and logs tables
do $$
declare
  v_table text;
begin
  foreach v_table in array array['spools', 'spool_quotas', 'active_print_claim', 'encrypted_print_logs']
  loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end $$;
