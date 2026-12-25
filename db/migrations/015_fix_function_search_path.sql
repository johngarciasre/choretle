-- Pin search_path on record_assignment_event() to clear Supabase security advisor 0011.
-- Function reads public.lists, writes public.assignment_events, and calls pg_catalog.gen_random_uuid().
alter function public.record_assignment_event() set search_path = public, pg_temp;
