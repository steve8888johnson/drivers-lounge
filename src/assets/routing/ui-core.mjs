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

export function reviewPresentation(route){
 const verified=hasIndependentlyVerifiedGuidance(route);
 const codes=new Set([...(route?.notices||[]),...(route?.criticalNotices||[])].map(n=>n?.code));
 let message='Guidance locked. The dashed line is for parked review only. Check the notices before recalculating.';
 if(codes.has('violatedAvoidUTurns')){
  message='Guidance locked. A U-turn was flagged. While parked, confirm the truck entrance with the facility before recalculating.';
 }else if(codes.has('violatedVehicleRestriction')||codes.has('violatedBlockedRoad')){
  message='Guidance locked. A restriction or closure was flagged. Check the restriction with the road authority before recalculating.';
 }else if(codes.has('secondaryProviderUnavailable')){
  message='Guidance locked. Independent verification is unavailable. Retry while parked when both providers are available.';
 }else if(route?.crossCheck?.status==='review'||route?.crossCheck?.status==='blocked'){
  message='Guidance locked. The providers did not agree. The dashed line is for parked review only.';
 }else if(route?.guidanceEligible===true&&route.crossCheck?.status==='aligned'&&!currentVerification(route)){
  message='Guidance locked. Route verification is missing, expired or does not match. Recalculate while parked.';
 }
 return verified?
  {line:{color:'#20c67a'},badge:'good',heading:'Review before movement',message:'',showSteps:true}:
  {line:{color:'#d97706',dashArray:'12 10'},badge:'bad',heading:'Guidance locked',message,showSteps:false};
}
