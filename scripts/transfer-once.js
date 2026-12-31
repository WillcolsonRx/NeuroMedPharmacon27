'use strict';
async function transfer(){
 const e=process.env;
 if(e.VERCEL_ENV!=='production'||new URL(e.SUPABASE_URL).origin!=='https://ghscjceldahdeesokvgt.supabase.co')throw Error();
 const np=require('../neuropass');
 const db=require('../supabaseStorage').getSupabaseStorage();
 const opts={...e,NEUROPASS_MANAGED:'true',NEUROPASS_SYNC_ENABLED:'true'};
 const {origin}=np.config(opts);
 const health=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!health.ok||(await health.json()).sync_enabled!==true)throw Error();
 const state=await np.command(db,'list',{offset:0},'worker',opts);
 if(state.total!==26||state.pending!==26||state.verified||state.eligible)throw Error();
 let total=0;
 for(let i=0;i<3;i++){
 const batch=await np.drain(db,opts,async(...args)=>{
 const r=await fetch(...args);
 console.log('NP_HTTP_'+r.status);
 return r;
 });
 console.log('NP_ACK_'+batch.acknowledged+'_OF_'+batch.processed);
 if(batch.acknowledged!==batch.processed)throw Error();
 total+=batch.acknowledged;
 }
 if(total!==26)throw Error();
}
transfer().catch(()=>{console.error('NP_TRANSFER_STOPPED');process.exitCode=1});
