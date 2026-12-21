const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {createSecretariat}=require('../secretariat');
const {deleteRegistration}=require('../deleteRegistration');
const body={id:23,ref:'NMP27-A123',confirmation:'NMP27-A123',deleteProof:false};
const key='r2-intake/NMP27-A123.jpg';
function mock({linked=false,shared=false,missing=false,fail=false,object=key}={}){
 const writes=[];
 return {writes,async request(path,opts={}){
  if(path.startsWith('/rest/v1/secretariat_members?'))return [{user_id:'staff'}];
  if(path.startsWith('/rest/v1/abstracts?'))return linked?[{id:1}]:[];
  if(opts.method==='DELETE'){
   writes.push(path);
   if(path.startsWith('/rest/v1/registrations?')){
    assert.ok(path.startsWith('/rest/v1/registrations?id=eq.23&ref_id=eq.NMP27-A123&select='));
    return missing?[]:[{id:23,ref_id:body.ref,payment_proof:'supabase://payment-proofs/'+object}];
   }
   assert.equal(path,'/storage/v1/object/payment-proofs');
   assert.deepEqual(JSON.parse(opts.body),{prefixes:[key]});
   if(fail)throw Error('storage failure');
   return [{name:key}];
  }
  return shared?[{id:9}]:[];
 }};
}
test('registration removal checks confirmation, linked abstracts and stale records',async()=>{
 const db=mock();
 for(const input of [{confirmation:'wrong'},{id:0},{ref:''},{id:'23'},{deleteProof:'true'}])
  await assert.rejects(deleteRegistration(db,{...body,...input}),{status:400});
 const linked=mock({linked:true});
 await assert.rejects(deleteRegistration(linked,body),{status:409});
 assert.equal(linked.writes.length,0);
 assert.equal(db.writes.length,0);
 const stale=mock({missing:true});
 await assert.rejects(deleteRegistration(stale,{...body,deleteProof:true}),{status:409});
 assert.equal(stale.writes.length,1);
});
test('proof cleanup is opt-in, scoped and reports partial failures',async()=>{
 for(const options of [{},{shared:true},{object:'r2-intake/NMP27-A321.jpg'},{fail:true}]){
  const db=mock(options);
  const result=await deleteRegistration(db,{...body,deleteProof:true});
  assert.equal(result.deleted,true);
  assert.equal(Boolean(result.warning),!!Object.keys(options).length);
  assert.equal(db.writes.length,options.shared||options.object?1:2);
 }
});
test('only approved same-origin MFA staff can delete a registration',async t=>{
 const storage=mock(), app=express(),origin='https://example.test';
 app.use(express.json(),createSecretariat({storage,env:{SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test',APP_URL:origin},fetchImpl:async()=>({ok:true,json:async()=>({id:'staff'})})}));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>server.close());
 const post=(aal,from=origin)=>fetch('http://127.0.0.1:'+server.address().port+'/registrations/delete',{method:'POST',headers:{origin:from,'Content-Type':'application/json',cookie:aal?'__Host-nmp_session=header.'+Buffer.from(JSON.stringify({aal})).toString('base64url')+'.signature':''},body:JSON.stringify(body)});
 assert.equal((await post()).status,401);
 assert.equal((await post('aal1')).status,403);
 assert.equal((await post('aal2','https://other.test')).status,403);
 assert.equal(storage.writes.length,0);
 assert.deepEqual(await (await post('aal2')).json(),{deleted:true,warning:null});
 assert.equal(storage.writes.length,1);
});
