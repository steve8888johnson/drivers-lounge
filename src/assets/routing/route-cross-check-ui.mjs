import'./route-packet-ui.mjs';
import'./route-incident-ui.mjs';
import'./guidance-event-bridge.mjs';

const $=selector=>document.querySelector(selector);

const rounded=value=>Number.isFinite(Number(value))?Math.round(Number(value)*10)/10:null;
const providerNames=crossCheck=>Array.isArray(crossCheck?.providers)?crossCheck.providers.filter(Boolean):[];

// Summarize only the alternatives actually checked. One provider route
// can appear in many pairs, so do not count pairs as independent reports.
export function lockedPairSummary(pairs){
 if(!Array.isArray(pairs)||!pairs.length||!pairs.every(p=>['ineligible','blocked','review'].includes(p?.status)))return null;
 const counts={excluded:0,path:0,travel:0,names:0,other:0};
 for(const p of pairs){
  const flags=Array.isArray(p.flags)?p.flags:[];
  if(p.status==='ineligible'||p.primaryCodes?.length||p.secondaryCodes?.length||flags.includes('primaryBlocked')||flags.includes('secondaryBlocked'))counts.excluded++;
  else if(flags.includes('geometry')||flags.includes('corridor')||flags.includes('accessPoints')||flags.includes('approach'))counts.path++;
  else if(flags.includes('distance')||flags.includes('time'))counts.travel++;
  else if(p.status==='review'&&flags.length===1&&flags[0]==='roadNames')counts.names++;
  else counts.other++;
 }
 return counts;
}

function reviewHint(counts,total){
 if(counts.excluded===total)return 'Every pair includes a restricted or ineligible route. Verify the truck entrances and vehicle restrictions before retrying.';
 if(counts.names)return counts.names+(counts.names===1?' pair failed':' pairs failed')+' only the road-name check. Verify the approaches, ramps and truck bypasses.';
 if(counts.path+counts.excluded===total&&counts.path)return 'Every remaining pair disagrees on the path or access points. Confirm the truck entrances and permitted corridor.';
 if(!counts.other&&counts.travel)return 'Even after excluding restricted routes and conflicting paths, travel times or distances disagree. Verify the departure time and truck profile.';
 return '';
}

function addressSummary(crossCheck){
 const checked=crossCheck.addressAudit;
 if(!checked)return '';
 const parts=[];
 for(const side of ['origin','destination']){
  const value=checked[side];
  if(crossCheck.addressHolds?.[side])continue;
  if(value?.status==='skipped')parts.push(side+' pin kept as selected');
  if(value?.status==='compared'&&Number.isInteger(value.meters)&&value.meters>=0)
   parts.push(side+' lookups differ by '+value.meters.toLocaleString()+' m');
 }
 return parts.length?'Address check — '+parts.join(', ')+'. Confirm actual truck gates separately.':'';
}

export function crossCheckPresentation(crossCheck={}){
 const status=String(crossCheck?.status||'unknown');
 const providers=providerNames(crossCheck),metrics=crossCheck?.metrics||{};
 if(status==='aligned'){
  const details=[];
  if(Number.isFinite(Number(metrics.distanceDeltaPct)))details.push(`distance difference ${rounded(metrics.distanceDeltaPct)}%`);
  if(Number.isFinite(Number(metrics.p95SeparationMeters)))details.push(`95% route separation within ${Math.round(Number(metrics.p95SeparationMeters)).toLocaleString()} m`);
  if(Number.isFinite(Number(metrics.roadNameOverlapPct)))details.push(`named-road overlap ${rounded(metrics.roadNameOverlapPct)}%`);
  return{tone:'good',eyebrow:'INDEPENDENT ROUTE CHECK',title:'Professional providers aligned',body:`${providers.join(' and ')||'Two configured providers'} produced route candidates within the current safety thresholds${details.length?`: ${details.join(' · ')}`:'.'}`,badge:'Cross-checked',...(crossCheck.addressAudit?{bodyExtra:' '+addressSummary(crossCheck)}:{})};
 }
 const differences=[];
 const auditText=addressSummary(crossCheck);
 if(auditText)differences.push(auditText.slice(0,-1));
 for(const side of ['origin','destination']){
  const hold=crossCheck.addressHolds?.[side];
  if(!hold)continue;
  const gap=Number.isInteger(hold.meters)&&hold.meters>500?(' by '+hold.meters.toLocaleString()+' m'):'';
  differences.push('Independent '+side+' address check '+(gap?'differs'+gap:'inconclusive')+'. Confirm the truck entrance with dispatch');
 }
 const common=crossCheck.persistentGaps;
 if(Number.isInteger(common?.pairs)&&common.pairs>1){
  const issues=[];
  for(const side of ['origin','destination']){
   if(Number.isInteger(common[side])&&common[side]>500)issues.push(side+' approach');
  }
  if(Number.isInteger(common.middle)&&common.middle>5000)issues.push('middle corridor');
  if(issues.length)differences.push('All '+common.pairs+' pairs left after provider exclusions disagree on the '+issues.join(' and '));
 }
 if(Number.isFinite(metrics.distanceDeltaPct))differences.push('Distance difference '+rounded(metrics.distanceDeltaPct)+'%');
 if(Number.isFinite(metrics.roadNameOverlapPct))differences.push('Named-road overlap '+rounded(metrics.roadNameOverlapPct)+'%');
 if(Number.isFinite(metrics.durationDeltaPct))differences.push('Time difference '+rounded(metrics.durationDeltaPct)+'%');
 if(Number.isFinite(metrics.maxSeparationMeters))differences.push('Largest sampled gap '+Math.round(metrics.maxSeparationMeters).toLocaleString()+' m');
 const gaps=crossCheck.approachGaps;
 for(const [key,phrase] of [['origin','departure'],['destination','arrival']]){
  const gap=gaps?.[key];
  if(!Number.isInteger(gap?.maxMeters)||gap.maxMeters<0||gap.samples!==42)continue;
  differences.push('Largest sampled gap within 2 km of '+phrase+' '+gap.maxMeters.toLocaleString()+' m');
 }
 if(crossCheck.flags?.includes('approach')){
  const stops=['origin','destination'].filter(k=>gaps?.[k]?.samples===42&&gaps[k].maxMeters>500);
  if(stops.length)differences.push('Confirm the '+stops.join(' and ')+' truck entrance and approach with dispatch');
 }
 const pairs=crossCheck?.pairEvidence;
 const counts=lockedPairSummary(pairs);
 const split=counts&&pairs.find(p=>p.flags?.includes('corridor')&&Number.isFinite(p.metrics?.middle?.within150Pct));
 if(split)differences.push('A route pair with similar trip totals still splits in the middle. Only '+split.metrics.middle.within150Pct+'% of its middle samples were within 150 m of the other route. Verify the truck corridor');
 if(counts&&pairs.length>1){
  differences.push('None of '+pairs.length+' route pairs passed');
  const hint=reviewHint(counts,pairs.length);
  if(hint)differences.push(hint.slice(0,-1));
 }
 const detail=differences.length?' '+differences.join('. ')+'.':'';
 if(status==='review')return{tone:'bad',eyebrow:'INDEPENDENT ROUTE CHECK',title:'Provider disagreement requires parked review',body:String(crossCheck?.reasons?.[0]||'The professional route candidates differ enough that unattended guidance is blocked.'),bodyExtra:detail,badge:'Guidance locked'};
 if(status==='blocked')return{tone:'bad',eyebrow:'INDEPENDENT ROUTE CHECK',title:'Independent route verification failed',body:String(crossCheck?.reasons?.[0]||crossCheck?.secondaryError||'A provider returned a critical restriction, disagreement or unavailable verification result.'),bodyExtra:detail,badge:'Guidance locked'};
 if(status==='single-provider')return{tone:'warning',eyebrow:'ROUTE VERIFICATION',title:'Single-provider route candidate',body:`${providers[0]||'The configured commercial engine'} produced this route, but an independent professional provider is not yet configured. Official restrictions and parked review still control.`,badge:'Not independently verified'};
 return{tone:'warning',eyebrow:'ROUTE VERIFICATION',title:'Cross-check status unavailable',body:'The app could not confirm an independent provider comparison for this route candidate.',badge:'Review required'};
}

function ensureCard(){
 let card=$('#route-cross-check');if(card)return card;
 const review=$('#route-review'),metrics=$('.route-metrics',review);if(!review)return null;
 card=document.createElement('section');card.id='route-cross-check';card.className='route-cross-check';card.hidden=true;
 card.innerHTML='<div><small id="cross-check-eyebrow">ROUTE VERIFICATION</small><strong id="cross-check-title">Verification pending</strong><p id="cross-check-body"></p></div><span id="cross-check-badge" class="status-chip warning">Pending</span>';
 if(metrics)metrics.insertAdjacentElement('afterend',card);else review.prepend(card);
 return card;
}

export function renderCrossCheck(crossCheck){
 const card=ensureCard();if(!card)return null;
 const view=crossCheckPresentation(crossCheck);card.className=`route-cross-check ${view.tone}`;card.hidden=false;
 $('#cross-check-eyebrow').textContent=view.eyebrow;$('#cross-check-title').textContent=view.title;$('#cross-check-body').textContent=view.body+(view.bodyExtra||'');
 const badge=$('#cross-check-badge');badge.textContent=view.badge;badge.className=`status-chip ${view.tone==='good'?'good':view.tone==='bad'?'bad':'warning'}`;
 return view;
}

function attach(){
 ensureCard();
 document.addEventListener('routing-route-response',event=>renderCrossCheck(event.detail?.crossCheck||event.detail?.route?.crossCheck||{}));
 const clear=()=>{const card=$('#route-cross-check');if(card)card.hidden=true;};
 $('#clear-route')?.addEventListener('click',clear);$('#origin')?.addEventListener('input',clear);$('#destination')?.addEventListener('input',clear);
}
if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',attach,{once:true});else attach();}
