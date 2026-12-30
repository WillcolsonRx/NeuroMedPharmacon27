begin;
create schema if not exists neuropass;
revoke all on schema neuropass from public, anon, authenticated;
create table if not exists neuropass.binding(
 singleton boolean primary key default true check(singleton), event_id text not null, fingerprint text not null
);
-- Latest-state transactional outbox. Keep a tombstone after registration deletion.
create table if not exists neuropass.delegates(
 id bigint primary key, status text not null default 'pending',
 paid boolean not null default false, credential text unique, generation integer not null default 1, urgent boolean default false, revoked_at timestamptz,
 revision bigint not null default 1, changed timestamptz not null default now(),
 delivery text not null default 'pending', attempts integer not null default 0,
 due timestamptz not null default now(), lease uuid, success timestamptz
);
create index if not exists np_due on neuropass.delegates(due,id) where delivery='pending';
create table if not exists neuropass.history(
 at_time timestamptz default clock_timestamp(), actor text, action text, delegate bigint, revision bigint
);
create index if not exists np_actor on neuropass.history(actor,at_time);
create or replace function neuropass.capture() returns trigger language plpgsql security definer
set search_path=pg_catalog,neuropass as $$
begin
 if tg_op='DELETE' then
  update delegates set status='deleted',urgent=true,revoked_at=now(),credential=null,paid=false,revision=revision+1,
   changed=now(),delivery='pending',attempts=0,due=now(),lease=null where id=old.id;
 else
  insert into delegates(id) values(new.id) on conflict(id) do update set
   urgent=true,revision=delegates.revision+1,changed=now(),delivery='pending',attempts=0,due=now(),lease=null,
   status=case when delegates.status='deleted' then 'revoked' else delegates.status end,
   paid=case when tg_op='INSERT' or old.payment_ref is distinct from new.payment_ref
    or old.payment_proof is distinct from new.payment_proof or old.amount is distinct from new.amount
    or old.currency is distinct from new.currency then false else delegates.paid end;
 end if;
 insert into history(actor,action,delegate,revision) select 'registration',tg_op,id,revision from delegates where id=coalesce(new.id,old.id);
 return null;
end $$;
drop trigger if exists np_capture on public.registrations;
create trigger np_capture after insert or delete or update of created_at,full_name,affiliation,category,ref_id,payment_ref,payment_proof,amount,currency,workshop,tier
 on public.registrations for each row execute function neuropass.capture();
insert into neuropass.delegates(id) select id from public.registrations on conflict do nothing;

create or replace view neuropass.records as
 select d.id, r.ref_id registration_number,r.full_name,r.affiliation institution,r.category delegate_category,
 d.status registration_status, (d.status='approved' and paid) access_eligibility,
 r.created_at,d.credential as salt,d.urgent,d.revoked_at,
 d.generation credential_version,d.changed updated_at,d.revision record_version,d.delivery,d.paid,d.status,d.success,d.attempts
 from neuropass.delegates d left join public.registrations r on r.id=d.id;

create or replace function public.np_command(op text,actor_id text,args jsonb)
 returns jsonb language plpgsql security definer set search_path=pg_catalog,neuropass as $$
declare
 target bigint:=(args->>'id')::bigint;
 ver bigint:=(args->>'version')::bigint;
 d delegates%rowtype;
 result jsonb;
 ticket uuid:=gen_random_uuid();
begin
 if op='bind' then
  insert into binding(event_id,fingerprint) values(args->>'event',args->>'fingerprint') on conflict do nothing;
 end if;
 if not exists(select from binding where event_id=args->>'event' and fingerprint=args->>'fingerprint') then
  raise exception 'NeuroPass binding required';
 end if;
 if op='bind' then return '{"ok":true}'; end if;
 if op='badges' then
  select jsonb_object_agg(id,jsonb_build_object('access',access_eligibility,'version',credential_version,'state',status,'delivery',delivery))
   into result from records where id in(select value::bigint from jsonb_array_elements_text(args->'ids'));
  return coalesce(result,'{}'::jsonb);
 end if;
 if op='credential' then
  select jsonb_build_object('salt',credential,'generation',generation,'status',status) into result from delegates where id=target;
  return result;
 end if;
 if op not in ('finish','claim') then
  perform pg_advisory_xact_lock(hashtext(actor_id));
  if (select count(*) from history where actor=actor_id and at_time>now()-interval '1 minute')>=60 then
    return '{"error":"limited"}';
  end if;
 end if;
 if op='list' then
  select jsonb_build_object('total',count(*) filter(where status<>'deleted'),
   'verified',count(*) filter(where paid),'generated',count(*) filter(where status not in ('deleted','revoked')),
   'urgent',count(*) filter(where urgent and delivery<>'synced'),
   'reconciled',(select max(at_time) from history where action='reconcile'),
   'health',(select action from history where action in ('ok','auth','conflict','retryable') order by at_time desc limit 1),
   'eligible',count(*) filter(where access_eligibility),'synced',count(*) filter(where delivery='synced' and status<>'deleted'),
   'pending',count(*) filter(where delivery='pending'),'failed',count(*) filter(where delivery='failed'),
   'revoked',count(*) filter(where status='revoked'),'last',max(success),'count',count(*),
   'rows',(select coalesce(jsonb_agg(to_jsonb(p)-'salt'),'[]') from
    (select * from records order by id limit 25 offset (args->>'offset')::int) p)) into result from records;
 elsif op='history' then
  select coalesce(jsonb_agg(h),'[]') into result from
   (select at_time,action,delegate,revision from history where action not in ('list','history') order by at_time desc limit 50 offset (args->>'offset')::int) h;
 elsif op='batch' then
  select coalesce(jsonb_agg(p),'[]') into result from (select * from records order by id limit 25 offset (args->>'offset')::int) p where access_eligibility;
 elsif op='export' then
  select coalesce(jsonb_agg(p),'[]') into result from (select * from records where id>(args->>'after')::bigint order by id limit 250) p;
 elsif op='claim' then
  with candidates as (select id from delegates where delivery='pending' and due<=now() order by urgent desc,due,id limit 10 for update skip locked),
  leased as (update delegates set lease=ticket,due=now()+interval '2 minutes' where id in(select id from candidates) returning id)
  select coalesce(jsonb_agg(to_jsonb(r)||jsonb_build_object('ticket',ticket)),'[]') into result from records r join leased using(id);
  return result;
 elsif op='finish' then
  update delegates set lease=null,urgent=urgent and args->>'outcome'<>'ok',attempts=attempts+1,
   delivery=case when args->>'outcome'='ok' then 'synced' when attempts>=7 or args->>'outcome'='conflict' then 'failed' else 'pending' end,
   success=case when args->>'outcome'='ok' then now() else success end,
   due=now()+interval '30 seconds'*power(2,attempts)
   where id=target and revision=ver and lease=(args->>'ticket')::uuid;
  op:=case when found then args->>'outcome' else 'obsolete' end;
 elsif op='pending' then
  update delegates set due=now() where delivery='pending' and lease is null and attempts=0;
 elsif op='periodic' then
  perform pg_advisory_xact_lock(4931273);
  if exists(select from history where action='reconcile' and at_time>now()-interval '24 hours') then return '{"ok":true}'; end if;
  update delegates set delivery='pending',attempts=0,due=now() where delivery='synced';
  op:='reconcile';
 elsif op='sync' then
  update delegates set delivery='pending',attempts=0,due=now(),lease=null where id=target and revision=ver and (lease is null or due<=now());
  if not found then return '{"error":"stale"}'; end if;
 elsif op in ('retry','reconcile') then
  update delegates set delivery='pending',attempts=0,due=now(),lease=null
   where (op='retry' and delivery='failed') or (op='reconcile' and delivery<>'pending');
 else
  select * into d from delegates where id=target for update;
  if not found or d.revision is distinct from ver or d.status='deleted' then return '{"error":"stale"}'; end if;
  if op='print' then
   if d.status<>'approved' or not d.paid then return '{"error":"ineligible"}'; end if;
   select to_jsonb(r) into result from records r where id=target;
  else
   if d.status='revoked' and op not in ('replace','verify','unverify') then return '{"error":"ineligible"}'; end if;
   case op
    when 'verify' then d.paid:=true;
    when 'unverify' then d.paid:=false;
    when 'approve' then
     if not d.paid or d.status='revoked' then return '{"error":"ineligible"}'; end if;
     d.status:='approved';
    when 'block' then d.status:='blocked';
    when 'cancel' then d.status:='cancelled';
    when 'revoke' then d.status:='revoked'; d.credential:=null; d.revoked_at:=now();
    when 'replace' then
     if not d.paid or d.status not in ('approved','revoked') then return '{"error":"ineligible"}'; end if;
     d.status:='approved'; d.revoked_at:=null;
     d.credential:=gen_random_uuid()::text||gen_random_uuid()::text;
     d.generation:=d.generation+1;
    else raise exception 'Invalid operation';
   end case;
   update delegates set urgent=urgent or op in ('cancel','block','revoke','replace','unverify'),revoked_at=d.revoked_at,status=d.status,paid=d.paid,credential=d.credential,generation=d.generation,
     revision=revision+1,changed=now(),delivery='pending',attempts=0,due=now(),lease=null where id=target returning revision into ver;
  end if;
 end if;
 insert into history(actor,action,delegate,revision) values(actor_id,op,target,ver);
 return coalesce(result,'{"ok":true}'::jsonb);
end $$;
revoke all on function public.np_command(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.np_command(text,text,jsonb) to service_role;
commit;
