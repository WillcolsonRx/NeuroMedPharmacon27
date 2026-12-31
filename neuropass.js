'use strict';
const crypto = require('node:crypto');
const {display} = require('./public/registration-reference');
const {url}=require('./delegateQr');
const hash=value=>crypto.createHash('sha256').update(value,'utf8').digest('hex');
function eventId(env){
  const event=env.NEUROPASS_EVENT_ID;
  if(env.NEUROPASS_MANAGED!=='true'||!event||!/^[a-z0-9-]{1,64}$/.test(event))throw Error('Configuration required');
  return event;
}
function command(storage,op,args={},actor_id='worker',env=process.env){
  const event=eventId(env);
  const fingerprint=hash(url({id:0,created_at:'binding'},env));
  return storage.rpc('np_command',{op,actor_id,args:{...args,event,fingerprint}});
}
function payload(row,env) {
  const {full_name,institution,delegate_category,registration_status,access_eligibility,
    credential_version,updated_at,record_version,revoked_at}=row;
  if(!Number.isSafeInteger(row.id)||row.id<1||!Number.isSafeInteger(record_version)||record_version<1||
    !Number.isSafeInteger(credential_version)||credential_version<1||!Number.isFinite(Date.parse(updated_at))||
    !['pending','approved','cancelled','revoked','blocked','deleted'].includes(registration_status)||
    typeof row.paid!=='boolean'||typeof access_eligibility!=='boolean'||(access_eligibility&&(!['pending','approved'].includes(registration_status)||revoked_at!=null))||
    (registration_status!=='deleted'&&(!full_name||!delegate_category||!row.created_at)))throw Error('Invalid registration');
  return {event_id:eventId(env),delegate_id:String(row.id),registration_number:display(row.registration_number),
    full_name,institution,delegate_category,registration_status,verification_status:row.paid?'verified':'unverified',
    access_eligibility,qr_credential_hash:access_eligibility?hash(url(row,env)):null,
    credential_version,updated_at,record_version,revoked_at};
}

function config(env) {
  if (env.NEUROPASS_SYNC_ENABLED !== 'true') return null;
  const {NEUROPASS_ORIGIN:origin,NEUROPASS_SYNC_SECRET:key,NEUROPASS_KEY_ID:kid} = env;
  if (!/^https:\/\/[a-z0-9.-]+$/.test(origin||'') || new URL(origin).origin!==origin ||
      !key || key.length<32 || !/^[\w-]{1,64}$/.test(kid||'')) throw Error('Invalid sync configuration');
  // A copied preview configuration must never redirect the live roster.
  // The external scheduler runs outside Vercel, so check the issuer too.
  const issuer=new URL(env.APP_URL).origin;
  const live=env.VERCEL_ENV==='production'||issuer==='https://neuro-med-pharmacon-27.vercel.app'||env.NEUROPASS_DEPLOYMENT==='production';
  if(live){
    if(!/^[0-9a-f]{64}$/.test(key)||key===env.SUPABASE_SERVICE_ROLE_KEY||key===env.DELEGATE_QR_SECRET)
      throw Error('Invalid production sync secret');
    const event=eventId(env);
    const reviewed=require('./neuropass-production.json');
    if(event==='fictional-demo'||kid==='nmp27-staging-v1'||new URL(origin).hostname.includes('staging')||
       !reviewed.some(r=>r.issuer===issuer && r.origin===origin && r.event===event && r.kid===kid)){
      throw Error('Unapproved production NeuroPass receiver');
    }
  }
  return {origin,key,kid};
}

async function send(record,{origin,key,kid},transport) {
  const event=record.event_id;
  const path = '/v1/events/'+event+'/delegates/'+record.delegate_id;
  const body = JSON.stringify(record);
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  const timestamp = String(Math.floor(Date.now()/1000));
  const nonce = crypto.randomUUID();
  const id = [event,record.delegate_id,record.record_version].join(':');
  const signed = ['PUT',path,kid,timestamp,nonce,id,digest].join('\n');
  const signature = crypto.createHmac('sha256',key).update(signed).digest('hex');
  const response = await transport(origin+path,{method:'PUT',body,redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{'content-type':'application/json','x-np-key':kid,'x-np-time':timestamp,
      'x-np-nonce':nonce,'idempotency-key':id,'x-np-signature':signature}});
  if ([401,403].includes(response.status)) return 'auth';
  if (response.status===409) return 'conflict';
  if (response.status!==200) return 'retryable';
  const ack = await response.json();
  return ack.event_id===event && ack.delegate_id===record.delegate_id &&
    ack.record_version===record.record_version && ack.digest===digest ? 'ok' : 'retryable';
}

async function drain(storage,env=process.env,transport=fetch) {
  const settings = config(env);
  if (!settings) return {disabled:true};
  const rows = await command(storage,'claim',{},'worker',env);
  const results = await Promise.all(rows.map(async row=>{
    let outcome;
    try { outcome=await send(payload(row,env),settings,transport); }
    catch { outcome='retryable'; }
    await command(storage,'finish',{id:row.id,version:row.record_version,ticket:row.ticket,outcome},'worker',env);
    return outcome;
  }));
  return {processed:results.length,acknowledged:results.filter(x=>x==='ok').length};
}

function csv(rows,basic,env) {
  const data=rows.map(row=>payload(row,env));
  const fields = basic ? ['id','name','org','category','status'] : 'event_id,delegate_id,registration_number,full_name,institution,delegate_category,registration_status,verification_status,access_eligibility,qr_credential_hash,credential_version,updated_at,record_version,revoked_at'.split(',');
  const cell = value=>{
    let text=String(value??'').replace(/[\x00-\x1f]/g,' ');
    if (/^\s*[=+@\-＝＋＠－]/u.test(text)) text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  };
  return [fields.join(','),...data.map(r=>(basic ?
    [r.delegate_id,r.full_name,r.institution,r.delegate_category,r.access_eligibility?r.registration_status:"inactive"] :
    fields.map(f=>r[f])).map(cell).join(','))].join('\r\n')+'\r\n';
}

async function card(rows,env) {
  const {jsPDF}=require('jspdf');
  if(!rows.length)throw Error('No eligible cards');
  const pdf=new jsPDF({compress:true,unit:'mm',format:[90,120],orientation:'portrait'});
  for(const [index,row] of rows.entries()){
  if(index)pdf.addPage([90,120],'portrait');
  const qr=await require('qrcode').toBuffer(url(row,env),{margin:4,scale:8,errorCorrectionLevel:'Q'});
  pdf.setFillColor(9,27,47).rect(0,0,90,20,'F');
  pdf.setTextColor(255,255,255).setFont('helvetica','bold').setFontSize(16);
  const center=(s,y)=>pdf.text(s,45,y,{align:'center'});
  center(env.NEUROPASS_CARD_TITLE||eventId(env),12);
  pdf.setTextColor(9,27,47);
  function fit(text,y,size,lines) {
    const value=String(text||'').replace(/\s+/g,' ').trim();
    if (/[^\x20-\xff]/.test(value)) throw Error('Unsupported typeface');
    let parts;
    do { pdf.setFontSize(size--); parts=pdf.splitTextToSize(value,82); } while(parts.length>lines && size>=7);
    if(parts.length>lines) throw Error('Card overflow');
    center(parts,y);
  }
  fit(row.full_name,29,16,2);
  pdf.setFont('helvetica','normal');
  fit(row.institution,44,10,3);
  fit(row.delegate_category,59,10,1);
  pdf.addImage(qr,'PNG',24,62,42,42);
  fit(display(row.registration_number),109,11,1);
  pdf.setFontSize(9); center(env.NEUROPASS_CARD_FOOTER||'',116);
  }
  return Buffer.from(pdf.output('arraybuffer'));
}

function allowed(env,id) {
  return Boolean(id && (env.NEUROPASS_STAFF_IDS||'').split(',').map(x=>x.trim()).includes(id));
}
function mount(router,storage,env) {
  router.post('/neuropass',async(req,res)=>{
    if (!allowed(env,req.admin.id)) return res.status(403).json({error:'Restricted to designated staff.'});
    if(env.NEUROPASS_MANAGED!=='true')return res.status(503).json({error:'Configuration required. Live synchronization is disabled.'});
    const {op,id,version,offset=0,format}=req.body||{};
    const positive=n=>Number.isSafeInteger(n)&&n>0;
    const single=['sync','print','approve','verify','unverify','block','cancel','replace','revoke'].includes(op);
    if (!req.is('application/json') || !(single || ['history','batch','pending','list','export','retry','reconcile'].includes(op)) ||
        (single && !(positive(id)&&positive(version))) || !Number.isSafeInteger(offset)||offset<0||offset>10000000 ||
        (op==='export'&&!['basic','extended'].includes(format))) return res.status(400).json({error:'Invalid NeuroPass request'});
    const run=args=>command(storage,op,args,req.admin.id,env);
    try {
      if (op==='export') {
        const rows=[];
        for (;;) {
          const page=await run({after:rows.at(-1)?.id||0});
          if (!Array.isArray(page)) return res.status(429).json({error:'Export paused. Try again later.'});
          rows.push(...page);
          if (page.length<250) break;
        }
        return res.attachment('neuropass-'+format+'.csv').send(csv(rows,format==='basic',env));
      }
      const result=await run(single?{id,version}:{offset});
      if (result.error==='limited') return res.status(429).json({error:'Please wait one minute.'});
      if (result.error) return res.status(409).json({error:'Registration changed or ineligible. Refresh and review.'});
      if (op==='pending' && env.NEUROPASS_SYNC_ENABLED==='true') return res.json(await drain(storage,env));
      if (op==='print') return res.attachment('ID-'+id+'.pdf').send(await card([result],env));
      if (op==='batch'){
        if(!result.length)return res.status(409).json({error:'No eligible delegates on this page.'});
        return res.attachment('IDs.pdf').send(await card(result,env));
      }
      if (op==='list'){
        try{result.enabled=Boolean(config(env));}catch{result.enabled=false;}
      }
      res.json(result);
    } catch {
      res.status(503).json({error:['batch','print'].includes(op)?'Unable to create card. Check name length and font support.':'NeuroPass unavailable. Check setup and refresh.'});
    }
  });
}
module.exports={config,mount,allowed,drain,payload,csv,card,command};
