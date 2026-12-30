// One-time deployment check. The empty JSON object cannot pass delegate validation.
// No database client or registration data is used.
const e=process.env,c=require('../neuropass-production.json')[0],crypto=require('node:crypto');
const log=s=>console.log('NP_PREFLIGHT:'+s);
(async()=>{
if(e.VERCEL_ENV!=='production'||e.NEUROPASS_MANAGED!=='false'||e.NEUROPASS_SYNC_ENABLED!=='false'||new URL(e.APP_URL).origin!==c.issuer||e.NEUROPASS_ORIGIN!==c.origin||e.NEUROPASS_EVENT_ID!==c.event||e.NEUROPASS_KEY_ID!==c.kid)return log('CONFIG_STOP');
if(!/^[0-9a-f]{64}$/.test(e.NEUROPASS_SYNC_SECRET||''))return log('KEY_FORMAT_STOP');
log('CONFIG_OK');
const path='/v1/events/'+c.event+'/delegates/9007199254740991',body='{}',t=String(Math.floor(Date.now()/1000)),nonce=crypto.randomUUID(),id=c.event+':9007199254740991:1';
const digest=crypto.createHash('sha256').update(body).digest('hex');
const sig=crypto.createHmac('sha256',e.NEUROPASS_SYNC_SECRET).update(['PUT',path,c.kid,t,nonce,id,digest].join('\n')).digest('hex');
const response=await fetch(c.origin+path,{method:'PUT',redirect:'error',body,signal:AbortSignal.timeout(10000),headers:{'content-type':'application/json','x-np-key':c.kid,'x-np-time':t,'x-np-nonce':nonce,'idempotency-key':id,'x-np-signature':sig}});
log('HTTP_'+response.status);
})().catch(()=>log('ERROR'));
