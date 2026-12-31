const test=require('node:test'), assert=require('node:assert/strict');
const dispatch=require('../neuropassDispatch');
const [p]=require('../neuropass-production.json');
test('production dispatch consumes a single ticket and preserves the staff configuration',async()=>{
 const env={VERCEL_ENV:'production',NEUROPASS_SYNC_ENABLED:'true',NEUROPASS_SYNC_SECRET:'a'.repeat(64),
 APP_URL:p.issuer,NEUROPASS_ORIGIN:p.origin,NEUROPASS_KEY_ID:p.kid,NEUROPASS_EVENT_ID:p.event,
 SUPABASE_URL:'https://ghscjceldahdeesokvgt.supabase.co'};
 let calls=0,used=false;
 const run=dispatch({rpc:async()=>{if(used)return false;return used=true}},env,async()=>{calls++;return {processed:1,acknowledged:1}});
 const request=token=>run({get:()=>token},{set(){},sendStatus:n=>n,status:n=>({end:()=>n})});
 const ticket='b'.repeat(64);
 assert.equal(await request(''),401);
 env.VERCEL_ENV='preview';assert.equal(await request(ticket),503);
 env.VERCEL_ENV='production';assert.equal(await request(ticket),204);
 assert.equal(await request(ticket),403);
 assert.equal(calls,1);assert.equal(env.NEUROPASS_MANAGED,undefined);
});
