'use strict';
const crypto=require('node:crypto');
const QR=require('qrcode');

// Stateless staff lookup only. Never use a lookup as evidence of payment or entry.
function token(row,env){
  const secret=env.DELEGATE_QR_SECRET || env.SUPABASE_SERVICE_ROLE_KEY;
  if(!secret || secret.length<32)throw Error('Missing QR key');
  const version=row.credential_version||1;
  if(version>1&&!row.salt)throw Error('Missing credential');
  const input=version===1?['nmp27-staff-lookup-v1',String(row.id),row.created_at]:
    ['staff-replacement',env.NEUROPASS_EVENT_ID,String(row.id),version,row.salt];
  const tag=crypto.createHmac('sha256',secret)
    .update(JSON.stringify(input))
    .digest('base64url');
  return row.id+'.'+tag;
}
function url(row,env){
  return new URL('/secretariat#delegate='+token(row,env),env.APP_URL).href;
}
function mount(router,rpc,env,route){
  const get=async id=>{
    const row=await rpc('secretariat_record',{p_table:'registrations',p_id:id});
    if(!row||env.NEUROPASS_MANAGED!=='true')return row;
    const meta=await require('./neuropass').command({rpc},'credential',{id},'lookup',env);
    if(!meta||['revoked','deleted','cancelled','blocked'].includes(meta.status))return null;
    return {...row,credential_version:meta.generation,salt:meta.salt};
  };
  router.get('/registrations/:id/qr.png',route(async(req,res)=>{
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1)return res.sendStatus(400);
    const row=await get(id);
    if(!row)return res.sendStatus(404);
    const png=await QR.toBuffer(url(row,env),{errorCorrectionLevel:'Q',margin:4,scale:12});
    res.type('png').send(png);
  }));
  router.post('/registrations/lookup',route(async(req,res)=>{
    const code=req.body?.code;
    const id=typeof code==='string' && /^([1-9]\d{0,15})\.[\w-]{43}$/.test(code) ? Number(code.split('.')[0]):0;
    const missing=()=>res.status(404).json({error:'Invalid QR code or registration no longer available.'});
    if(!id||!Number.isSafeInteger(id))return missing();
    const row=await get(id);
    if(!row||!crypto.timingSafeEqual(Buffer.from(token(row,env)),Buffer.from(code)))return missing();
    const {full_name,email,phone,affiliation,category,tier,workshop,amount,currency,ref_id,payment_ref,created_at}=row;
    res.json({id,full_name,email,phone,affiliation,category,tier,workshop,amount,currency,ref_id,payment_ref,created_at,payment_proof:Boolean(row.payment_proof)});
  }));
}
module.exports={mount,url};
