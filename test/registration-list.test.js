const test=require('node:test');
const assert=require('node:assert/strict');
const {unzipSync,strFromU8}=require('fflate');
const {createSecretariat}=require('../secretariat');
const {exportList}=require('../registrationList');
const express=require('express');

test('only MFA staff can view and download all participant pages without payment data',async t=>{
 const data=Array.from({length:53},(_,i)=>({id:53-i,full_name:'Name '+i,affiliation:'R&D <College>',email:'example@example.test',phone:'00123456789',payment_ref:'PRIVATE_PROOF'}));
 data[0].full_name='=1+1';
 const storage={request:async()=>[{user_id:'staff-1'}],rpc:async(name,{p_table,p_page,p_limit})=>{
  assert.equal(name,'secretariat_records');
  assert.equal(p_table,'registrations');
  return {total:data.length,rows:data.slice(p_page*p_limit,(p_page+1)*p_limit)};
 }};
 const app=express();
 app.use(createSecretariat({storage,env:{SUPABASE_URL:'https://project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test',APP_URL:'https://example.test'},fetchImpl:async()=>({ok:true,json:async()=>({id:'staff-1',email:'staff@example.test'})})}));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>server.close());
 const get=(path,aal='aal2')=>fetch('http://127.0.0.1:'+server.address().port+path,{headers:aal?{cookie:'__Host-nmp_session=header.'+Buffer.from(JSON.stringify({aal})).toString('base64url')+'.signature'}:{}});
 const list=await (await get('/records/registrations?page=1&view=participants')).json();
 assert.deepEqual(list.rows[0],[26,'Name 25','R&D <College>','example@example.test','00123456789','Registered']);
 for(const ext of ['docx','xlsx']){
  const url='/participants/'+ext;
  assert.equal((await get(url,null)).status,401);
  assert.equal((await get(url,'aal1')).status,403);
  const res=await get(url);
  assert.equal(res.status,200);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.ok(res.headers.get('content-disposition').includes('.'+ext));
  const files=unzipSync(new Uint8Array(await res.arrayBuffer()));
  const xml=Object.keys(files).filter(k=>k.endsWith('.xml')).map(k=>strFromU8(files[k])).join('');
  for(const text of ['Name 52','00123456789','R&amp;D &lt;College&gt;','=1+1']) assert.ok(xml.includes(text),text);
  assert.ok(!xml.includes('PRIVATE_PROOF'));
  assert.ok(!xml.includes('<f>'));
  assert.equal(ext==='docx'?(xml.match(/<w:tr>/g)||[]).length:(xml.match(/<row /g)||[]).length,ext==='docx'?54:56);
 }
});

test('empty or inconsistent registration sets cannot produce a misleading file',async()=>{
 await assert.rejects(exportList(async()=>({rows:[],total:0}),'docx'),{status:404});
 await assert.rejects(exportList(async()=>({rows:[{id:1}],total:2}),'xlsx'),{status:409});
});
