'use strict';
const {display}=require('./public/registration-reference');

function reject(status,message){
  throw Object.assign(new Error(message),{status});
}

async function removeProof(storage,record){
  const prefix='supabase://payment-proofs/';
  const uri=record.payment_proof;
  if(!uri || uri.startsWith('data:'))return null;
  const warning='Registration deleted. Separate proof removal could not be verified. Check Supabase Storage.';
  if(!uri.startsWith(prefix))return warning;
  const key=uri.slice(prefix.length);
  const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:png|jpe?g|webp|pdf)$/i;
  const intake=/^r2-intake\/(NMP27-(?:DEL-[A-F0-9]{32}|A[1-9]\d{0,9}))\.(?:png|jpe?g|webp|pdf)$/;
  if(!uuid.test(key) && intake.exec(key)?.[1]!==record.ref_id)return warning;
  try{
    for(const table of ['registrations','sponsorships']){
      const matches=await storage.request('/rest/v1/'+table+'?select=id&payment_proof=eq.'+encodeURIComponent(uri)+'&limit=1');
      if(!Array.isArray(matches)||matches.length)return 'Registration deleted. The proof was retained because it may be shared.';
    }
    const removed=await storage.request('/storage/v1/object/payment-proofs',{
      method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({prefixes:[key]})
    });
    return Array.isArray(removed)&&removed.some(item=>item.name===key)?null:warning;
  }catch{return warning;}
}

async function deleteRegistration(storage,body){
  const {id,ref,confirmation,deleteProof}=body||{};
  if(!Number.isSafeInteger(id)||id<1||typeof ref!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(ref)||
     confirmation!==display(ref)||typeof deleteProof!=='boolean')reject(400,'Enter the displayed registration ID to confirm.');
  const linked=await storage.request('/rest/v1/abstracts?select=id&registration_ref=eq.'+encodeURIComponent(ref)+'&limit=1');
  if(!Array.isArray(linked)||linked.length)reject(409,'This registration is linked to an abstract and cannot be deleted.');
  // Match both identifiers in the DELETE itself. The database foreign key also
  // blocks concurrent abstract submissions from becoming orphaned.
  const fields=deleteProof?'id,ref_id,payment_proof':'id,ref_id';
  const rows=await storage.request('/rest/v1/registrations?id=eq.'+id+'&ref_id=eq.'+encodeURIComponent(ref)+'&select='+fields,{
    method:'DELETE',headers:{Prefer:'return=representation'}
  });
  if(!Array.isArray(rows)||rows.length!==1||rows[0].id!==id||rows[0].ref_id!==ref)
    reject(409,'Registration was missing or changed. Refresh the list.');
  return {deleted:true,warning:deleteProof?await removeProof(storage,rows[0]):null};
}
module.exports={deleteRegistration};
