-- Migration: Track spool ACE Pro slot mounting/unmounting intervals for disambiguating duplicate spools in Cloud History

create table if not exists public.spool_slot_history (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  spool_id uuid not null references public.spools(id) on delete cascade,
  ace_slot smallint not null check (ace_slot between 1 and 4),
  mounted_at timestamptz not null default now(),
  unmounted_at timestamptz
);

create index if not exists idx_spool_slot_history_group_slot_time
  on public.spool_slot_history (group_id, ace_slot, mounted_at desc);

create index if not exists idx_spool_slot_history_spool_open
  on public.spool_slot_history (spool_id)
  where unmounted_at is null;

alter table public.spool_slot_history enable row level security;

drop policy if exists "Group members can view spool slot history" on public.spool_slot_history;
create policy "Group members can view spool slot history"
  on public.spool_slot_history
  for select
  using (private.is_group_member(group_id));

grant select on public.spool_slot_history to authenticated;

create or replace function private.sync_spool_slot_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.ace_slot is not null and coalesce(new.archived, false) = false then
      insert into public.spool_slot_history (group_id, spool_id, ace_slot, mounted_at, unmounted_at)
      values (new.group_id, new.id, new.ace_slot, now(), null);
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if (old.ace_slot is distinct from new.ace_slot)
       or (coalesce(old.archived, false) is distinct from coalesce(new.archived, false)) then
      if old.ace_slot is not null then
        update public.spool_slot_history
        set unmounted_at = now()
        where spool_id = new.id
          and unmounted_at is null;
      end if;

      if new.ace_slot is not null and coalesce(new.archived, false) = false then
        insert into public.spool_slot_history (group_id, spool_id, ace_slot, mounted_at, unmounted_at)
        values (new.group_id, new.id, new.ace_slot, now(), null);
      end if;
    end if;
    return new;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_sync_spool_slot_history on public.spools;
create trigger trg_sync_spool_slot_history
  after insert or update of ace_slot, archived on public.spools
  for each row
  execute function private.sync_spool_slot_history();

-- Non-destructive backfill for spools currently mounted in ACE Pro slots
insert into public.spool_slot_history (group_id, spool_id, ace_slot, mounted_at, unmounted_at)
select
  s.group_id,
  s.id,
  s.ace_slot,
  coalesce(s.updated_at, now()),
  null
from public.spools s
where s.ace_slot is not null
  and coalesce(s.archived, false) = false
  and not exists (
    select 1
    from public.spool_slot_history h
    where h.spool_id = s.id
      and h.unmounted_at is null
  );
