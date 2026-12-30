const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {command,payload,drain,csv,card,allowed}=require('../neuropass');
const {url}=require('../delegateQr');
const env={APP_URL:'https://example.test',DELEGATE_QR_SECRET:'fictional'.repeat(5),NEUROPASS_MANAGED:'true',NEUROPASS_EVENT_ID:'test-a',NEUROPASS_ORIGIN:'https://mock.test',NEUROPASS_SYNC_SECRET:'test'.repeat(10),NEUROPASS_KEY_ID:'test',NEUROPASS_SYNC_ENABLED:'true'};
test('NeuroPass lifecycle, SQL grants, outbox, mock receiver and print',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const sql=fs.readFileSync('supabase/migrations/20261230_neuropass.sql','utf8');
 await db.exec(`create role anon;create role authenticated;create role service_role;create table registrations(id bigint primary key,created_at timestamptz default now(),full_name text,ref_id text,category text,affiliation text,amount int,currency text,workshop int,tier text,payment_ref text,payment_proof text);
 insert into registrations(id,full_name,ref_id,category,affiliation)values(1,'=Example','TEST-1','Student','Test University');`);
 await db.exec(sql);await db.exec(sql);
 const storage={rpc:async(_,p)=>(await db.query('select np_command($1,$2,$3) as output',[p.op,p.actor_id,JSON.stringify(p.args)])).rows[0].output};
 const run=(op,args={})=>command(storage,op,{offset:0,...args},'tester',env);
 const list=()=>run('list');
 const first=async()=>(await list()).rows[0];
 const act=async op=>run(op,{id:1,version:(await first()).record_version});
 await run('bind');
 assert.equal(allowed(env,'someone'),false);
 assert.equal((await db.query("select has_function_privilege('authenticated','np_command(text,text,jsonb)','execute') as ok")).rows[0].ok,false);
 await assert.rejects(command(storage,'list',{},'tester',{...env,NEUROPASS_EVENT_ID:'test-b'}));
 await assert.rejects(command(storage,'list',{},'tester',{...env,APP_URL:'https://wrong.test'}));
 assert.equal((await list()).eligible,0);
 assert.equal((await act('approve')).error,'ineligible');
 const old=url(await first(),env);
 await act('verify');await act('approve');
 assert.equal(url(await act('print'),env),old);
 await db.exec("update registrations set full_name='=Changed' where id=1");
 assert.equal(url(await act('print'),env),old);
 const initial=payload(await act('print'),env);
 assert.equal(initial.qr_credential_hash,crypto.createHash('sha256').update(old).digest('hex'));
 const [a,b]=await Promise.all([run('claim'),run('claim')]);
 assert.equal(a.length+b.length,1);
 const lease=[...a,...b][0];
 await act('replace');
 await run('finish',{id:1,ticket:lease.ticket,version:lease.record_version,outcome:'ok'});
 assert.equal((await first()).delivery,'pending');
 const replaced=url(await act('print'),env);
 assert.notEqual(old,replaced);
 await act('cancel');assert.equal((await act('print')).error,'ineligible');
 await act('approve');assert.equal(url(await act('print'),env),replaced);
 await act('revoke');assert.equal((await first()).access_eligibility,false);
 await act('replace');
 const row=await act('print');
 assert(!csv([row],false,env).includes(row.salt));
 assert(csv([row],true,env).includes("'=Changed"));
 assert.equal((await card([row,row],env)).toString().match(/\/Type \/Page\b/g).length,2);
 assert((await drain(storage,{...env,NEUROPASS_SYNC_ENABLED:'false'})).disabled);
 const latest=new Map(),nonces=new Set();
 const mock=async (u,{headers:h,body})=>{
  const digest=crypto.createHash('sha256').update(body).digest('hex');
  const data=['PUT',new URL(u).pathname,h['x-np-key'],h['x-np-time'],h['x-np-nonce'],h['idempotency-key'],digest].join('\n');
  assert.equal(crypto.createHmac('sha256',env.NEUROPASS_SYNC_SECRET).update(data).digest('hex'),h['x-np-signature']);
  assert(!nonces.has(h['x-np-nonce']));nonces.add(h['x-np-nonce']);
  const {delegate_id,event_id,record_version}=JSON.parse(body);
  if(latest.get(delegate_id)>record_version)return {status:409};
  latest.set(delegate_id,record_version);
  return {status:200,json:async()=>({delegate_id,event_id,record_version,digest})};
 };
 for(const transport of [async()=>{throw Error('offline')},async()=>({status:200,json:async()=>({})}),async()=>({status:403})]){
  await drain(storage,env,transport);
  assert.equal((await first()).delivery,'pending');
  assert.equal((await drain(storage,env,mock)).processed,0);
  await db.exec('update neuropass.delegates set due=now()');
 }
 assert.equal((await drain(storage,env,mock)).acknowledged,1);
 await run('reconcile');await drain(storage,env,mock);assert.equal(latest.size,1);
 latest.set('1',999);await act('sync');await drain(storage,env,mock);
 assert.equal((await list()).failed,1);await run('retry');
 await db.exec("update registrations set payment_ref='changed';insert into registrations(id,full_name,category)select i,'Test','Student' from generate_series(2,256)i");
 assert.equal((await list()).eligible,0);
 assert.equal((await run('export',{after:0})).length,250);
 assert.equal((await run('export',{after:250})).length,6);
 assert.equal((await drain(storage,env,mock)).processed,10);
 await db.exec('delete from registrations where id=1');
 assert.equal((await first()).status,'deleted');
});

test('management endpoint rejects ordinary staff, missing MFA, bad origins and invalid actions',async t=>{
 const express=require('express');
 const {createSecretariat}=require('../secretariat');
 const app=express();app.use(express.json());
 let actor='other',calls=0;
 const storage={request:async()=>[{}],rpc:async(name,p)=>{
  calls++;assert.equal(name,'np_command');assert.equal(p.actor_id,'authorized');return {rows:[]};
 }};
 app.use(createSecretariat({storage,env:{...env,NEUROPASS_SYNC_ENABLED:'false',NEUROPASS_STAFF_IDS:'authorized',SUPABASE_URL:env.APP_URL},fetchImpl:async()=>({ok:true,json:async()=>({id:actor})})}));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>server.close());
 const post=(op,aal='aal2',origin=env.APP_URL)=>fetch('http://127.0.0.1:'+server.address().port+'/neuropass',{method:'POST',headers:{'content-type':'application/json',origin,cookie:'__Host-nmp_session=h.'+Buffer.from(JSON.stringify({aal})).toString('base64url')+'.s'},body:JSON.stringify({op})});
 assert.equal((await post('list')).status,403);actor='authorized';
 assert.equal((await post('list','aal1')).status,403);
 assert.equal((await post('list','aal2','https://other.test')).status,403);
 assert.equal((await post('claim')).status,400);
 assert.equal((await post('replace')).status,400);
 assert.equal(calls,0);
 assert.equal((await (await post('list')).json()).enabled,false);
 assert.equal(calls,1);
});

test('production rejects copied staging settings and unreviewed receivers before reading the queue',async()=>{
 let reads=0,requests=0;
 const storage={rpc:async()=>{reads++;return []}};
 const transport=async()=>{requests++};
 const staging={...env,NEUROPASS_ORIGIN:'https://neuropass-receiver-staging.niper-raebareli-alumni.workers.dev',NEUROPASS_KEY_ID:'nmp27-staging-v1',NEUROPASS_EVENT_ID:'fictional-demo'};
 for(const target of [{VERCEL_ENV:'production'},{APP_URL:'https://neuro-med-pharmacon-27.vercel.app'},{NEUROPASS_DEPLOYMENT:'production'}]){
  for(const settings of [staging,env]){
   await assert.rejects(drain(storage,{...settings,...target,NEUROPASS_SYNC_SECRET:crypto.randomBytes(32).toString("hex")},transport),/Unapproved production/);
  }
 }
 assert.equal(reads,0);assert.equal(requests,0);
});

test('production requires the reviewed tuple and dedicated literal hex secret',async()=>{
 const {config}=require('../neuropass');
 const [r]=require('../neuropass-production.json');
 const key=crypto.randomBytes(32).toString('hex');
 const input={...env,VERCEL_ENV:'production',APP_URL:r.issuer,NEUROPASS_ORIGIN:r.origin,NEUROPASS_EVENT_ID:r.event,NEUROPASS_KEY_ID:r.kid,NEUROPASS_SYNC_SECRET:key};
 assert.equal(config(input).origin,r.origin);
 for(const bad of [{APP_URL:'https://example.test'},{NEUROPASS_ORIGIN:'https://example.test'},{NEUROPASS_EVENT_ID:'wrong'},{NEUROPASS_KEY_ID:'wrong'},{NEUROPASS_SYNC_SECRET:'A'.repeat(64)},{NEUROPASS_SYNC_SECRET:key+'\n'},{SUPABASE_SERVICE_ROLE_KEY:key},{DELEGATE_QR_SECRET:key}])assert.throws(()=>config({...input,...bad}));
 const off={...input,NEUROPASS_MANAGED:'false',NEUROPASS_SYNC_ENABLED:'false',NEUROPASS_SYNC_SECRET:undefined};
 assert.deepEqual(await drain(null,off,null),{disabled:true});
 const row={id:101,created_at:'2026-12-01T00:00:00+00:00'};
 assert.equal(url(row,off),url({...row,credential_version:1},input));
});

test('staging the migration in a rollback transaction preserves the original registration',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec("create role anon;create role authenticated;create role service_role;create table registrations(id bigint primary key,created_at timestamptz default now(),full_name text,ref_id text,category text,affiliation text,amount int,currency text,workshop int,tier text,payment_ref text,payment_proof text);insert into registrations(id,full_name,ref_id,category,amount,payment_ref) values(1,'Fictional','DEMO-1','Faculty',100,'demo')");
 const read=async()=> (await db.query('select * from registrations')).rows;
 const before=await read();
 const sql=fs.readFileSync('supabase/migrations/20261230_neuropass.sql','utf8');
 await db.exec(sql.replace(/commit;\s*$/i,''));
 assert.deepEqual(await read(),before);
 await db.exec('rollback');
 assert.deepEqual(await read(),before);
 assert.equal((await db.query("select to_regnamespace('neuropass') as np")).rows[0].np,null);
});
