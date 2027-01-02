// ES module state belongs to this page. Another tab may prepare a different
// route, and persistent storage may be unavailable or stale.
let reviewedRoute=null;
export function setReviewedRoute(route){reviewedRoute=route;}
export function getReviewedRoute(){return reviewedRoute;}

const pad=value=>String(value).padStart(2,'0');

export function formatLocalDateTimeInput(value){
 const date=value instanceof Date?value:new Date(value);
 if(Number.isNaN(date.valueOf()))return'';
 return`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function permittedModePresentation(enabled){
 return enabled?{
  buttonText:'Open permitted-load routing',
  buttonClass:'permit-action',
  heading:'Issued permit route required',
  chip:'Permit workflow',
  status:'This movement must use the issued-permit workflow. Open Permitted Loads, import every state permit, verify the complete authorized route, and resolve all border gaps before guidance.'
 }:{
  buttonText:'Build truck route',
  buttonClass:'',
  heading:'Complete the route and profile',
  chip:'Not ready',
  status:''
 };
}

export function hasBlockingRouteNotice(route){
 if(!route)return true;
 if(route.guidanceEligible===false)return true;
 const secondary=route.crossCheck?.secondary;
 if(secondary?.guidanceEligible===false||secondary?.criticalNoticeCount>0||secondary?.criticalNoticeCodes?.length)return true;
 if(Array.isArray(route.criticalNotices)&&route.criticalNotices.length)return true;
 return Array.isArray(route.notices)&&route.notices.some(notice=>notice?.blocking===true||String(notice?.severity||'').toLowerCase()==='critical');
}

export function currentVerification(route,now=Date.now()){
 const record=route?.safetyRecord;
 if(record?.schema!=='dl-route-safety-record/v1'||record.decision!=='allowed'||!Array.isArray(record.blockers)||record.blockers.length)return false;
 const calculated=Date.parse(route.calculatedAt),generated=Date.parse(record.generatedAt),expires=Date.parse(record.expiresAt);
 if(!(calculated<=now&&now<calculated+3600000&&generated<=now&&now<expires&&expires<=generated+14400000))return false;
 const summary=record.route,providers=record.verification?.configured;
 return Boolean(summary&&summary.calculatedAt===route.calculatedAt&&summary.provider===route.provider&&
  Array.isArray(route.geometry)&&route.geometry.length>=2&&summary.geometryPoints===route.geometry.length&&
  Array.isArray(route.steps)&&route.steps.length>0&&summary.stepCount===route.steps.length&&
  record.verification?.crossCheckStatus==='aligned'&&Array.isArray(providers)&&
  new Set(providers.filter(p=>typeof p==='string'&&p.trim()).map(p=>p.trim().toLowerCase())).size>=2);
}

export function hasIndependentlyVerifiedGuidance(route,now=Date.now()){
 return route?.guidanceEligible===true&&route.crossCheck?.status==='aligned'&&route.crossCheck?.guidanceEligible===true&&!hasBlockingRouteNotice(route)&&currentVerification(route,now);
}

export const truckRouteConsensusPath='/api/truck-route-consensus';

export function reviewArrival(departure,durationSeconds,now=Date.now()){
 const start=departure?Date.parse(departure):now;
 if(!Number.isFinite(start)||!Number.isFinite(durationSeconds)||durationSeconds<0)return '—';
 const arrival=new Date(start+durationSeconds*1000);
 if(!Number.isFinite(arrival.getTime()))return '—';
 const sameDay=arrival.toDateString()===new Date(now).toDateString();
 return arrival.toLocaleString([],{...sameDay?{}:{month:'short',day:'numeric'},hour:'numeric',minute:'2-digit'});
}

function stopHint(labels){
 if(!Array.isArray(labels))return '';
 if(labels.includes('origin')&&labels.includes('destination'))return 'both stops';
 if(labels.includes('origin'))return 'the origin';
 if(labels.includes('destination'))return 'the destination';
 return '';
}

// Distances describe only the displayed candidate. An interior gap, a
// rounded offset of zero or an incomplete list cannot establish an end.
function modeGapLengths({nonTruck,zones,gaps}){
 if(!Array.isArray(gaps)||gaps.length!==nonTruck||gaps.length>2||zones.includes('middle'))return '';
 const ends=new Map();
 for(const gap of gaps){
  if(!gap||!Number.isSafeInteger(gap.lengthMeters)||gap.lengthMeters<=0||
     !Number.isSafeInteger(gap.fromStartMeters)||!Number.isSafeInteger(gap.fromEndMeters))return '';
  const pickup=gap.touchesStart===true&&gap.touchesEnd===false&&gap.fromStartMeters===0&&gap.fromEndMeters>0;
  const delivery=gap.touchesEnd===true&&gap.touchesStart===false&&gap.fromEndMeters===0&&gap.fromStartMeters>0;
  const side=pickup?'origin':delivery?'destination':null;
  if(!side||ends.has(side)||!zones.includes(side))return '';
  ends.set(side,(pickup?'first ':'last ')+gap.lengthMeters.toLocaleString('en-US')+' m');
 }
 if(ends.size!==zones.length)return '';
 return ' On this option, truck mode is unconfirmed for the '+[ends.get('origin'),ends.get('destination')].filter(Boolean).join(' and ')+'.';
}
export function modeGapSummary(coverage){
 if(!coverage?.complete||coverage.confirmed!==false||!(coverage.nonTruck>0)||!Array.isArray(coverage.zones))return '';
 const labels=[];
 if(coverage.zones.includes('origin'))labels.push('near pickup');
 if(coverage.zones.includes('middle'))labels.push('along the corridor');
 if(coverage.zones.includes('destination'))labels.push('near delivery');
 if(!labels.length)return '';
 const place=labels.length===3?labels.slice(0,2).join(', ')+' and '+labels[2]:labels.join(' and ');
 return 'TomTom reports a gap in truck routing '+place+'.'+modeGapLengths(coverage);
}
export function reviewPresentation(route){
 const verified=hasIndependentlyVerifiedGuidance(route);
 const codes=new Set([...(route?.notices||[]),...(route?.criticalNotices||[])].map(n=>n?.code));
 const secondaryCodes=route?.crossCheck?.secondary?.criticalNoticeCodes;
 if(Array.isArray(secondaryCodes))for(const code of secondaryCodes)codes.add(code);
 let message='Guidance locked. The dashed line is for parked review only. Check the notices before recalculating.';
 const access=route?.crossCheck?.accessReview;
 const restriction=stopHint(access?.restrictions),turn=stopHint(access?.uTurns);
 const gap=modeGapSummary(route?.crossCheck?.secondary?.truckCoverage)||modeGapSummary(route?.truckCoverage);
 const missingMode=codes.has('truckModeUnconfirmed')||codes.has('nonTruckSection');
 if(codes.has('florida4TruckRestriction')){
  const roads=codes.has('florida95TruckRestriction')?'Orlando I-4 Express and South Florida 95 Express':'Orlando I-4 Express';
  message='Guidance locked. Check a truck route outside '+roads+' lanes.';
 }else if(codes.has('florida95TruckRestriction')){
  message='Guidance locked. A candidate uses South Florida 95 Express lanes. Confirm a route that permits this truck.';
 }else if(codes.has('pulaskiTruckRestriction')){
  message='Guidance locked. A candidate uses the Pulaski Skyway. Confirm a permitted truck crossing and review any NYC trailer restrictions.';
 }else if(codes.has('carpoolEligibilityUnverified')){
  message='Guidance locked. A candidate requires carpool lane access. Confirm a truck route without that section.';
 }else if(codes.has('houstonDockUnverified')){
  message='Guidance locked. No loading or unloading on the Houston convention center frontage. Confirm the assigned truck dock and gate.';
 }else if(codes.has('whiteHouseAccessUnverified')){
  message='Guidance locked. White House access is restricted. Confirm the authorized stop and access instructions with the receiving office.';
 }else if(codes.has('nycTrailerAccessUnverified')){
  message='Guidance locked. Confirm local access for this trailer length with NYC DOT. Check the truck route, any permit or exception, and all road warnings.';
 }else if(missingMode){
  message='Guidance locked. Check truck access and any additional restrictions while parked.';
 }else if(codes.has('violatedVehicleRestriction')||codes.has('violatedBlockedRoad')||codes.has('officialCommercialRoadProhibition')){
  message=restriction?'Guidance locked. A restriction was flagged near '+restriction+'. Confirm commercial access with the road authority before recalculating.':
   'Guidance locked. A restriction or closure was flagged. Check the restriction with the road authority before recalculating.';
 }else if(codes.has('violatedAvoidUTurns')){
  message=turn?'Guidance locked. U-turn risk near '+turn+'. While parked, confirm truck access with the facility before recalculating.':
   'Guidance locked. A U-turn was flagged. While parked, confirm the truck entrance with the facility before recalculating.';
 }else if(codes.has('truckAddressUnverified')){
  message='Guidance locked. Confirm the '+(stopHint(Object.keys(route?.crossCheck?.addressHolds||{}))||'truck entrances')+' with dispatch. The address check failed.';
 }else if(codes.has('secondaryProviderUnavailable')){
  message='Guidance locked. Independent verification is unavailable. Retry while parked when both providers are available.';
 }else if(route?.crossCheck?.status==='review'||route?.crossCheck?.status==='blocked'){
  const flags=route.crossCheck.flags;
  if(Array.isArray(flags)&&flags.includes('corridor'))
   message='Guidance locked. The middle paths disagree. Confirm the permitted truck corridor while parked.';
  else if(Array.isArray(flags)&&flags.length===1&&flags[0]==='roadNames')
   message='Guidance locked. Road names differ. Compare the approaches, ramps and exits while parked.';
  else if(Array.isArray(flags)&&flags.includes('geometry'))
   message='Guidance locked. The providers show different paths. Confirm the truck entrances and compare the corridors while parked.';
  else message='Guidance locked. The providers did not agree. The dashed line is for parked review only.';
 }else if(route?.guidanceEligible===true&&route.crossCheck?.status==='aligned'&&!currentVerification(route)){
  message='Guidance locked. Route verification is missing, expired or does not match. Recalculate while parked.';
 }
 if(missingMode)message+=' '+(gap||'Truck routing was not confirmed over the whole trip.');
 return verified?
  {line:{color:'#20c67a'},badge:'good',heading:'Review before movement',message:'',showSteps:true}:
  {line:{color:'#d97706',dashArray:'12 10'},badge:'bad',heading:'Guidance locked',message,showSteps:false};
}
