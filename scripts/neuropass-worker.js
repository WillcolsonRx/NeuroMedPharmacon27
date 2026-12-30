// Run from a trusted scheduler with server-only credentials.
const {createSupabaseStorage}=require('../supabaseStorage');
const {drain,command}=require('../neuropass');
async function work(){
  const bind=process.argv[2]==='--bind';
  if(!bind && process.env.NEUROPASS_SYNC_ENABLED!=='true') return;
  const storage=createSupabaseStorage({url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY});
  if(bind)return command(storage,'bind');
  await command(storage,'periodic');
  for(let batch=0;batch<10;batch++){
    const result=await drain(storage);
    console.log(result);
    if(result.processed<10) break;
  }
}
work().catch(()=>{console.error('NeuroPass worker unavailable'); process.exitCode=1;});
