// Private deployment check. No calls to the NeuroPass receiver.
async function check(){
 const e=process.env;
 const [{issuer,event,origin,kid}]=require('../neuropass-production.json');
 if(e.VERCEL_ENV!=='production'||e.NEUROPASS_SYNC_ENABLED!=='false'||
   e.NEUROPASS_EVENT_ID!==event||e.NEUROPASS_ORIGIN!==origin||e.NEUROPASS_KEY_ID!==kid||
   new URL(e.APP_URL).origin!==issuer||new URL(e.SUPABASE_URL).origin!=='https://ghscjceldahdeesokvgt.supabase.co')throw Error();
 const {url}=require('../delegateQr');
 const {command}=require('../neuropass');
 const storage=require('../supabaseStorage').getSupabaseStorage();
 const opts={...e,NEUROPASS_MANAGED:'true'};
 const run=(op,args={})=>command(storage,op,args,'production-preflight',opts);
 const rows=await storage.request('/rest/v1/registrations?select=id,created_at&order=id.asc');
 if(!Array.isArray(rows)||!rows.length)throw Error();
 await run('bind');
 const state=await run('list',{offset:0});
 if(state.total!==rows.length||state.synced!==0||state.generated!==rows.length)throw Error();
 const codes=new Set();
 for(const row of rows){
  const meta=await run('credential',{id:row.id});
  if(!meta||meta.generation!==1||meta.salt!==null||meta.status!=='pending')throw Error();
  const old=url(row,e);
  if(old!==url({...row,credential_version:meta.generation,salt:meta.salt},opts))throw Error();
  codes.add(old);
 }
 if(codes.size!==rows.length)throw Error();
 console.log('NP_BIND_MATCH_'+codes.size);
}
check().catch(()=>{console.error('NP_BIND_CHECK_FAILED');process.exitCode=1});
