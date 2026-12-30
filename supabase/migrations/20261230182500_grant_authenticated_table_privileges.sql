-- Ensure the authenticated role has explicit SQL privileges on all SpoolSplit tables
-- (RLS policies strictly restrict rows to group members via private.is_group_member).

grant usage on schema public to authenticated;

grant select, insert, update on table public.groups to authenticated;
grant select, insert, update on table public.group_members to authenticated;
grant select, insert, update on table public.spools to authenticated;
grant select, insert, update on table public.spool_quotas to authenticated;
grant select, insert on table public.encrypted_print_logs to authenticated;
