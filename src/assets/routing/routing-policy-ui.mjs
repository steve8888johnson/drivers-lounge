const $=selector=>document.querySelector(selector);
function setMapMessage(message){const box=$('#map-message');if(!box||!message)return;box.textContent=message;box.className='map-message bad';box.hidden=false;}
export function supportsAddressAudit(health){
 return health?.policy?.environment==='preview'&&health.policy.globalDisabled!==true&&
  health.status==='dual_provider_ready'&&health.guidanceAllowed===true&&health.readiness?.releaseEligible===true&&
  health.providers?.[0]==='HERE Routing API v8'&&health.providers?.[1]==='TomTom Routing API v1';
}
export async function refreshRoutingPolicyStatus({fetcher=fetch}={}){
 const badge=$('#engine-badge');if(!badge)return null;
 try{
  const response=await fetcher('/api/truck-route-health',{cache:'no-store'}),data=await response.json();
  if(!response.ok)throw Error(data?.error||'Routing health check failed.');
  const ready=data.status==='dual_provider_ready'&&data.configured===true&&
   data.guidanceAllowed===true&&data.crossCheckConfigured===true&&data.readiness?.releaseEligible===true&&
   data.policy?.globalDisabled!==true;
  if(ready){
   badge.textContent='Two routing providers connected';badge.className='status-chip good';
  }else if(data.policy?.globalDisabled){
   badge.textContent='Routing safety hold active';badge.className='status-chip bad';
   setMapMessage('Routing guidance is temporarily disabled by the safety operations policy.');
  }else if(data.configured){
   badge.textContent='Parked review only';badge.className='status-chip warning';
   setMapMessage('Guidance requires agreement between two independent professional truck-routing providers.');
  }else{badge.textContent='Engine setup required';badge.className='status-chip warning';}
  badge.dataset.policyVersion=String(data.policy?.version||'');return data;
 }catch(error){badge.textContent='Engine status unavailable';badge.className='status-chip bad';return{error:String(error?.message||error)};}
}
