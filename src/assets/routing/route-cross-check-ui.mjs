import{modeGapSummary}from'./ui-core.mjs';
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

function excludedReview(check){
 const data=check.excludedPairGaps;
 if(!['blocked','review'].includes(check.status)||!Number.isSafeInteger(data?.pairs)||data.pairs<2||
    data.pairs!==check.pairEvidence?.length||check.persistentGaps?.pairs!==0||
    lockedPairSummary(check.pairEvidence)?.excluded!==data.pairs)return;
 const issues=[],ends=[];
 for(const [side,place] of [['origin','pickup'],['destination','delivery']]){
  if(!Number.isSafeInteger(data[side])||data[side]<=500)continue;
  ends.push(side);
  issues.push('at least '+data[side].toLocaleString('en-US')+' m near '+place);
 }
 const corridor=Number.isSafeInteger(data.middle)&&data.middle>5000;
 if(corridor)issues.push('at least '+data.middle.toLocaleString('en-US')+' m in the middle (95th percentile)');
 if(!issues.length)return;
 return {ends,corridor,text:'All '+data.pairs+' excluded pairs also showed a path difference of '+issues.join(' and ')};
}

function passengerReview(check){
 const sides=check?.accessReview?.passengerTerminals;
 if(!Array.isArray(sides))return '';
 const ends=['origin','destination'].filter(k=>sides.includes(k));
 if(!ends.length)return '';
 const place=ends.length===2?'both stops':ends[0]==='origin'?'pickup':'delivery';
 return 'Airport passenger terminal roads appeared near '+place+'. Confirm the receiving building, truck gate and handler with dispatch';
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
 const excluded=excludedReview(crossCheck);
 if(excluded)differences.push(excluded.text);
 const terminal=passengerReview(crossCheck);
 if(terminal)differences.push(terminal);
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
  if(hint&&!crossCheck.addressHolds&&!crossCheck.flags?.includes('approach')&&!split)differences.push(hint.slice(0,-1));
 }
 const detail=differences.length?' '+differences.join('. ')+'.':'';
 if(status==='review')return{tone:'bad',eyebrow:'INDEPENDENT ROUTE CHECK',title:'Provider disagreement requires parked review',body:String(crossCheck?.reasons?.[0]||'The professional route candidates differ enough that unattended guidance is blocked.'),bodyExtra:detail,badge:'Guidance locked'};
 if(status==='blocked')return{tone:'bad',eyebrow:'INDEPENDENT ROUTE CHECK',title:'Independent route verification failed',body:String(crossCheck?.reasons?.[0]||crossCheck?.secondaryError||'A provider returned a critical restriction, disagreement or unavailable verification result.'),bodyExtra:detail,badge:'Guidance locked'};
 if(status==='single-provider')return{tone:'warning',eyebrow:'ROUTE VERIFICATION',title:'Single-provider route candidate',body:`${providers[0]||'The configured commercial engine'} produced this route, but an independent professional provider is not yet configured. Official restrictions and parked review still control.`,badge:'Not independently verified'};
 return{tone:'warning',eyebrow:'ROUTE VERIFICATION',title:'Cross-check status unavailable',body:'The app could not confirm an independent provider comparison for this route candidate.',badge:'Review required'};
}

// Only the displayed trip can supply labels. Never copy rejected alternatives,
// provider messages, record IDs, or device coordinates as a proposed entrance.
export function dispatchRequest(check={},payload={}){
 if(!['blocked','review'].includes(check.status))return '';
 const route=payload?.route||{},profile=route.profile||{};
 const first=check.pairEvidence?.[0];
 const notices=[...(route.criticalNotices||[]),...(route.notices||[])];
 const codes=new Set([...notices.map(n=>n.code),...(first?.primaryCodes||[]),...(first?.secondaryCodes||[]),
  ...(check.secondary?.criticalNoticeCodes||[])]);
 if(codes.has('secondaryProviderUnavailable')||check.secondaryError)return '';
 const sides=['origin','destination'];
 const roles=code=>sides.filter(s=>notices.some(n=>n.code===code&&n.stopRoles?.includes(s)));
 const venueQuestions=[
  ['houstonDockUnverified','Confirm the assigned Houston freight dock. Loading and unloading are prohibited on the convention center frontage on Avenida de las Americas.'],
  ['dallasDockReview','Verify whether the Dallas event uses Canton Gate and where trucks must check in.'],
  ['atlantaDockReview','Confirm the GWCC building and dock, and whether the event uses the Ivan Allen Jr Boulevard marshaling yard.'],
  ['savannahDockReview','Confirm the Savannah exhibit hall, North or South dock, assigned bay and any offsite truck staging.']
 ];
 const common=check.persistentGaps;
 const excluded=excludedReview(check);
 const coverage=check.secondary?.truckCoverage||route.truckCoverage;
 const gapNote=modeGapSummary(coverage);
 const affected=sides.filter(s=>{
  const gap=check.approachGaps?.[s];
  return venueQuestions.some(([code])=>roles(code).includes(s))||excluded?.ends.includes(s)||(gapNote&&coverage.zones.includes(s))||check.addressHolds?.[s]||common?.[s]>500||(gap?.samples===42&&gap.maxMeters>500)||
   (Array.isArray(check.accessReview?.passengerTerminals)&&check.accessReview.passengerTerminals.includes(s))||
   check.accessReview?.uTurns?.includes(s)||check.accessReview?.restrictions?.includes(s)||
   roles('nycTrailerAccessUnverified').includes(s)||roles('whiteHouseAccessUnverified').includes(s);
 });
 const label=side=>String(payload?.[side]?.label||'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,180);
 // Resolved stops without a street label may contain literal coordinates.
 // Keep raw pins out of the copyable message, including the other stop.
 const privateLabel=value=>/[+\-−]?\d{1,3}(?:\.\d+)?\s*[,;]\s*[+\-−]?\d{1,3}(?:\.\d+)?(?:\s|$)/.test(value);
 const from=label('origin'),to=label('destination');
 const lines=['Truck guidance locked. Please verify this trip before I recalculate.'];
 if(from&&to&&!privateLabel(from)&&!privateLabel(to))lines.push('Requested stops — '+from+' → '+to+'.');
 const specs=[];
 if(Number.isFinite(profile.trailerLengthFt)&&profile.trailerLengthFt>0)specs.push(profile.trailerLengthFt+' ft trailer');
 if(Number.isFinite(profile.grossWeightLb)&&profile.grossWeightLb>0)specs.push(profile.grossWeightLb.toLocaleString('en-US')+' lb gross');
 if(Number.isFinite(profile.overallLengthFt)&&profile.overallLengthFt>0)specs.push(profile.overallLengthFt+' ft overall');
 if(Number.isSafeInteger(profile.axleCount)&&profile.axleCount>0)specs.push(profile.axleCount+' axles');
 if(specs.length)lines.push('Truck profile — '+specs.join(', ')+'.');
 if(gapNote)lines.push(gapNote);
 if(excluded)lines.push(excluded.text+'.');
 const terminal=passengerReview(check);
 if(terminal)lines.push(terminal+'.');
 if(codes.has('florida4TruckRestriction'))lines.push('Confirm a permitted truck corridor outside Orlando I-4 Express.');
 if(codes.has('florida95TruckRestriction'))lines.push('Confirm an eligible truck corridor outside the South Florida 95 Express lanes.');
 if(codes.has('pulaskiTruckRestriction'))lines.push('Confirm a truck crossing that avoids the Pulaski Skyway.');
 if(codes.has('carpoolEligibilityUnverified'))lines.push('Verify a route without carpool-only lanes.');
 if(codes.has('whiteHouseAccessUnverified')){
  const stops=roles('whiteHouseAccessUnverified');
  const purpose=stops.length!==1?'stop':stops[0]==='origin'?'pickup':'delivery';
  lines.push('Obtain the authorized '+purpose+' location and access instructions from the White House receiving office.');
 }
 if(codes.has('nycTrailerAccessUnverified'))lines.push('Confirm the designated truck route and applicable permit or exception with NYC DOT for '+(roles('nycTrailerAccessUnverified').join(' and ')||'the NYC stop')+'.');
 for(const [code,question] of venueQuestions){
  for(const side of roles(code))lines.push((side==='origin'?'Pickup':'Delivery')+' — '+question);
 }
 for(const side of affected){
  const turn=check.accessReview?.uTurns?.includes(side);
  const address=check.addressHolds?.[side];
  const reasons=[];
  if(address)reasons.push('unverified address');
  if(turn)reasons.push('U-turn flagged');
  if(check.accessReview?.restrictions?.includes(side))reasons.push('access restriction');
  lines.push('Send the '+side+' truck gate pin and '+(side==='origin'?'exit':'entry')+' instructions'+(turn?' avoiding U-turns':'')+(reasons.length?' ('+reasons.join(', ')+')':'')+'.');
 }
 if(!affected.length)lines.push('Confirm both truck gate pins and the permitted approaches.');
 if(profile.hazmatCategories?.length)lines.push('Confirm the authorized hazmat corridor and tunnel restrictions for the actual load with the carrier safety team.');
 else if(excluded?.corridor||(gapNote&&coverage.zones.includes('middle'))||common?.middle>5000||check.flags?.includes('corridor')||check.pairEvidence?.some(p=>p.flags?.includes('corridor')))
  lines.push('Confirm the permitted truck corridor, including the required highway and interchanges.');
 else if(!affected.length||check.flags?.includes('geometry'))lines.push('Verify the truck corridor and applicable road restrictions.');
 return lines.join('\n');
}

function renderRequest(card,request){
 card.querySelector('.dispatch-check')?.remove();
 if(!request)return;
 const panel=document.createElement('details');
 panel.className='dispatch-check';
 panel.innerHTML='<summary>Review request for dispatch</summary><p></p><button type="button">Copy request</button><span role="status"></span>';
 const text=panel.querySelector('p'),status=panel.querySelector('span');
 text.textContent=request;
 panel.querySelector('button').addEventListener('click',async()=>{
  try{await navigator.clipboard.writeText(text.textContent);status.textContent='Copied. Nothing sent.';}
  catch{status.textContent='Select the text above to copy it.';}
 });
 card.querySelector('div').append(panel);
}

function ensureCard(){
 let card=$('#route-cross-check');if(card)return card;
 const review=$('#route-review'),metrics=$('.route-metrics',review);if(!review)return null;
 card=document.createElement('section');card.id='route-cross-check';card.className='route-cross-check';card.hidden=true;
 card.innerHTML='<div><small id="cross-check-eyebrow">ROUTE VERIFICATION</small><strong id="cross-check-title">Verification pending</strong><p id="cross-check-body"></p></div><span id="cross-check-badge" class="status-chip warning">Pending</span>';
 if(metrics)metrics.insertAdjacentElement('afterend',card);else review.prepend(card);
 return card;
}

export function renderCrossCheck(crossCheck,payload){
 const card=ensureCard();if(!card)return null;
 const view=crossCheckPresentation(crossCheck);card.className=`route-cross-check ${view.tone}`;card.hidden=false;
 $('#cross-check-eyebrow').textContent=view.eyebrow;$('#cross-check-title').textContent=view.title;$('#cross-check-body').textContent=view.body+(view.bodyExtra||'');
 renderRequest(card,dispatchRequest(crossCheck,payload));
 const badge=$('#cross-check-badge');badge.textContent=view.badge;badge.className=`status-chip ${view.tone==='good'?'good':view.tone==='bad'?'bad':'warning'}`;
 return view;
}

function attach(){
 ensureCard();
 document.addEventListener('routing-route-response',event=>renderCrossCheck(event.detail?.crossCheck||event.detail?.route?.crossCheck||{},event.detail));
 const clear=()=>{const card=$('#route-cross-check');if(card){card.hidden=true;renderRequest(card,'');}};
 $('#clear-route')?.addEventListener('click',clear);$('#origin')?.addEventListener('input',clear);$('#destination')?.addEventListener('input',clear);
}
if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',attach,{once:true});else attach();}
