-- Production only. Requires pg_net and pg_cron. No long-lived secrets in jobs.
create table neuropass.dispatch_ticket (
  digest bytea primary key, expires timestamptz not null
);
revoke all on neuropass.dispatch_ticket from public,anon,authenticated;
create function public.np_consume_dispatch(ticket text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  delete from neuropass.dispatch_ticket
    where digest = sha256(convert_to(ticket,'UTF8')) and expires > now();
  return found;
end $$;
revoke all on function public.np_consume_dispatch(text) from public,anon,authenticated;
grant execute on function public.np_consume_dispatch(text) to service_role;

create function neuropass.dispatch_due(force_check boolean default false) returns bigint
language plpgsql security invoker set search_path = '' as $$
declare token text;
begin
  delete from neuropass.dispatch_ticket where expires <= now();
  if not force_check and not exists (
    select from neuropass.delegates where delivery='pending' and due<=now()
  ) then return null; end if;
  token := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
  insert into neuropass.dispatch_ticket values (sha256(convert_to(token,'UTF8')), now()+interval '50 seconds');
  return net.http_post(
    url := 'https://neuro-med-pharmacon-27.vercel.app/api/internal/neuropass-dispatch',
    headers := jsonb_build_object('Content-Type','application/json','x-np-dispatch',token),
    body := '{}'::jsonb, timeout_milliseconds := 45000);
end $$;
revoke all on function neuropass.dispatch_due(boolean) from public,anon,authenticated;
select cron.schedule('neuropass-production-dispatch','* * * * *','select neuropass.dispatch_due();');
notify pgrst, 'reload schema';
-- Pause with select cron.unschedule('neuropass-production-dispatch');
