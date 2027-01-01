import{approachGaps,middleGap}from'./candidate-diagnostics.mjs';
import{distanceMeters,nearestGeometryDistance}from'./core.mjs';

const finite=(value,fallback=0)=>{const number=Number(value);return Number.isFinite(number)?number:fallback};
const positive=value=>Math.max(0,finite(value));
// Normalize only explicit route designations, keeping local directional
// names, route letters, business roads, ramps, spurs and bypasses distinct.
function fold(value){
 const label=String(value||'').toLowerCase().replace(/\bu\.s\./g,'us').replace(/[^a-z0-9]+/g,' ').trim();
 return label.replace(/^(?:i|interstate(?: highway)?) ?(\d+[a-z]?)(?: [nesw])?$/,'i $1')
  .replace(/^(?:united states highway|us(?: highway| hwy| route)?) ?(\d+[a-z]?)(?: [nesw])?$/,'us $1')
  .replace(/^(?:state route|state highway|sr) ?(\d+[a-z]?)(?: [nesw])?$/,'sr $1');
}
const relativeDelta=(a,b)=>{const left=positive(a),right=positive(b),base=Math.max(left,right,1);return Math.abs(left-right)/base};

function sampledPoints(geometry=[],limit=96){
 if(!Array.isArray(geometry)||!geometry.length)return[];
 if(geometry.length<=limit)return geometry;
 const points=[];for(let index=0;index<limit;index++){const source=Math.round(index*(geometry.length-1)/(limit-1));points.push(geometry[source]);}
 return points;
}

function routeSeparation(sourceGeometry,targetGeometry){
 const samples=sampledPoints(sourceGeometry),distances=[];
 for(const point of samples){const nearest=nearestGeometryDistance(point,targetGeometry);if(Number.isFinite(nearest?.distance))distances.push(nearest.distance);}
 if(!distances.length)return{meanMeters:Infinity,p95Meters:Infinity,maxMeters:Infinity,samples:0};
 const sorted=[...distances].sort((a,b)=>a-b),mean=distances.reduce((sum,value)=>sum+value,0)/distances.length,p95=sorted[Math.min(sorted.length-1,Math.floor(sorted.length*.95))];
 return{meanMeters:Math.round(mean),p95Meters:Math.round(p95),maxMeters:Math.round(sorted.at(-1)),samples:distances.length};
}

function roadSet(route){
 const roads=new Map();
 for(const step of route?.steps||[]){
  const name=fold(step.road);
  if(name.length<2)continue;
  if(!roads.has(name))roads.set(name,[]);
  roads.get(name).push(step);
 }
 return roads;
}
const asRouteNumber=label=>/^(?:i|us|sr) \d+[a-z]?$/.test(label);
function sameSegment(left,right){
 // A matching number alone cannot join roads. Require two substantial
 // maneuver legs with both ends nearby and in the same travel order.
 return Array.isArray(left.coordinate)&&Array.isArray(right.coordinate)&&
  Array.isArray(left.end)&&Array.isArray(right.end)&&
  distanceMeters(left.coordinate,left.end)>500&&distanceMeters(right.coordinate,right.end)>500&&
  distanceMeters(left.coordinate,right.coordinate)<=150&&distanceMeters(left.end,right.end)<=150;
}
function legs(route){
 const parts=new Map();
 for(const [index,step] of (route?.steps||[]).entries()){
  const name=fold(step.road);
  if(!name||/\b(?:ramp|spur|business|bypass|byp|express toll|truck|frontage|service|exit)\b/.test(name))continue;
  const refs=[name,...(Array.isArray(step.roadNumbers)?step.roadNumbers:[]).map(fold)].filter(asRouteNumber);
  if(!refs.length)continue;
  if(!parts.has(name))parts.set(name,[]);
  parts.get(name).push({refs,coordinate:step.coordinate,end:route.steps[index+1]?.coordinate});
 }
 return parts;
}
// Require a common stretch in travel order, even when the providers
// split one highway into different numbers of instructions.
function sharesHighway(primary,secondary,name,matches){
 const stretches=(route,labels)=>{
  const points=[];
  for(const [index,step] of route.steps.entries()){
   const from=step.geometryIndex,to=route.steps[index+1]?.geometryIndex;
   if(!labels.includes(fold(step.road))||!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<=from||to>=route.geometry.length)continue;
   points.push(route.geometry.slice(from,to+1));
  }
  return points;
 };
 const unsigned=stretches(primary,[name]),signed=stretches(secondary,matches);
 for(const path of unsigned){
  if(distanceMeters(path[0],path.at(-1))<500)continue;
  for(const segment of signed){
   const start=nearestGeometryDistance(path[0],segment),end=nearestGeometryDistance(path.at(-1),segment);
   if(start.distance<=150&&end.distance<=150&&start.index<end.index)return true;
  }
 }
 return false;
}
// Match a provider-supplied highway number even when an interchange
// splits the same stretch into different numbers of instructions.
const shield=value=>{
 const ref=fold(value).replace(/ ([nsew])$/,'');
 return /^(?:i|us|al|ak|az|ar|ca|co|ct|de|dc|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy) \d+[a-z]?$/.test(ref)?ref:'';
};
const specialty=/\b(?:exit|ramp|spur|business|bus|bypass|byp|truck|frontage|service|access|toll|express lanes?|transit|hov|connector|alternate|alt)\b/;
function numberedStretches(route,pending){
 const stretches=[];
 let previous=new Map();
 for(const [i,s] of (route.steps||[]).entries()){
  const name=fold(s.road),start=s.geometryIndex,end=route.steps[i+1]?.geometryIndex;
  const refs=[...new Set((Array.isArray(s.roadNumbers)?s.roadNumbers:[]).map(shield).filter(Boolean))];
  const current=new Map();
  if(pending.has(name)&&!specialty.test(name)&&Number.isInteger(start)&&Number.isInteger(end)&&start>=0&&end>start&&end<route.geometry.length){
   for(const ref of refs){
    let stretch=previous.get(ref);
    if(!stretch||stretch.name!==name||stretch.end!==start){
     stretch={name,ref,refs,start,end};
     stretches.push(stretch);
    }else{
     stretch.end=end;
     stretch.refs=stretch.refs.filter(x=>refs.includes(x));
    }
    current.set(ref,stretch);
   }
  }
  previous=current;
 }
 return stretches;
}
function namedByNumber(name,ref){
 if(shield(name)===ref)return true;
 const number=ref.split(' ')[1];
 // A generic route number only matches if both feeds also report the
 // same state-qualified shield. An Interstate is a different designation.
 return !/^(?:i|us) /.test(ref)&&(name==='sr '+number||new RegExp('^[a-z ]+ state (?:route|highway) '+number+'(?: [nesw])?$').test(name));
}
function orderedOverlap(left,right){
 if(left.length<5||right.length<5||distanceMeters(left[0],left.at(-1))<500||distanceMeters(right[0],right.at(-1))<500)return false;
 if(distanceMeters(left[0],right[0])>150||distanceMeters(left.at(-1),right.at(-1))>150)return false;
 const length=path=>path.slice(1).reduce((m,p,i)=>m+distanceMeters(path[i],p),0);
 if(relativeDelta(length(left),length(right))>.08)return false;
 // Test interior positions in both directions. Project onto segments
 // because sparse vertices can be hundreds of metres apart.
 function follows(a,b){
  let last=-1;
  for(let i=1;i<10;i++){
   const p=a[Math.round((a.length-1)*i/10)],scale=Math.cos(p[0]*Math.PI/180);
   let distance=Infinity,position=0;
   for(let j=1;j<b.length;j++){
    const x=(b[j-1][1]-p[1])*scale,y=b[j-1][0]-p[0];
    const dx=(b[j][1]-b[j-1][1])*scale,dy=b[j][0]-b[j-1][0];
    const t=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
    const gap=((x+t*dx)**2+(y+t*dy)**2);
    if(gap<distance){distance=gap;position=j-1+t;}
   }
   if(Math.sqrt(distance)*111320>35||position<last)return false;
   last=position;
  }
  return true;
 }
 return follows(left,right)&&follows(right,left);
}
function matchStretches(primary,secondary,a,b,aliases,common){
 const left=numberedStretches(primary,a),right=numberedStretches(secondary,b);
 for(const l of left){
  if(!a.has(l.name))continue;
  for(const r of right){
   if(!b.has(r.name)||l.ref!==r.ref||common.includes(l.ref))continue;
   // Do not use a shared trunk to equate two otherwise distinct
   // signed roads or to count a previously matched shield twice.
   if((shield(l.name)&&shield(l.name)!==l.ref)||(shield(r.name)&&shield(r.name)!==r.ref))continue;
   const sharesTwo=l.refs.filter(x=>r.refs.includes(x)).length>=2;
   if(!sharesTwo&&!namedByNumber(l.name,l.ref)&&!namedByNumber(r.name,r.ref))continue;
   if((asRouteNumber(l.name)&&!namedByNumber(l.name,l.ref))||(asRouteNumber(r.name)&&!namedByNumber(r.name,r.ref)))continue;
   if(!orderedOverlap(primary.geometry.slice(l.start,l.end+1),secondary.geometry.slice(r.start,r.end+1)))continue;
   a.delete(l.name);b.delete(r.name);common.push(l.ref);
   aliases.push({method:'numbered-stretch',name:l.name,other:r.name,number:l.ref});
   break;
  }
 }
}
function roadOverlap(primary,secondary,close){
 const left=roadSet(primary),right=roadSet(secondary);
 const common=[...left.keys()].filter(value=>right.has(value));
 const a=new Set([...left.keys()].filter(value=>!right.has(value)));
 const b=new Set([...right.keys()].filter(value=>!left.has(value)));
 const aliases=[];
 if(close){
  // On a curved beltway sign directions can change several times even
  // though the other provider consistently supplies the unsigned name.
  // Only group multiple compass variants when the bare label exists.
  for(const [unsigned,signed] of [[a,b],[b,a]]){
   for(const name of unsigned){
    if(!/\b(?:beltway|turnpike|tpke|expressway|expy|freeway|fwy)$/.test(name))continue;
    const matches=['n','s','e','w'].map(d=>name+' '+d).filter(v=>signed.has(v));
    if(matches.length<2||!sharesHighway(unsigned===a?primary:secondary,unsigned===a?secondary:primary,name,matches))continue;
    unsigned.delete(name);for(const v of matches)signed.delete(v);
    common.push(name);aliases.push({method:'compass-labels',name,matches});
   }
  }
  const lhs=legs(primary),rhs=legs(secondary);
  for(const [name,sections] of lhs){
   if(!a.has(name))continue;
   for(const [other,segments] of rhs){
    if(!b.has(other)||asRouteNumber(name)===asRouteNumber(other))continue;
    const number=asRouteNumber(name)?name:other;
    if(!sections.some(l=>l.refs.includes(number)&&segments.some(r=>r.refs.includes(number)&&sameSegment(l,r))))continue;
    a.delete(name);b.delete(other);common.push(number);
    aliases.push({method:'number-and-leg',name,other,number});break;
   }
  }
  matchStretches(primary,secondary,a,b,aliases,common);
 }
 const union=common.length+a.size+b.size;
 return{score:union?common.length/union:0,common:common.slice(0,30),primaryOnly:[...a].slice(0,30),secondaryOnly:[...b].slice(0,30),aliases:aliases.slice(0,15)};
}

function endpointDelta(primary,secondary){
 const first=route=>route?.geometry?.[0],last=route=>route?.geometry?.at?.(-1);
 const start=first(primary)&&first(secondary)?distanceMeters(first(primary),first(secondary)):Infinity;
 const end=last(primary)&&last(secondary)?distanceMeters(last(primary),last(secondary)):Infinity;
 return{startMeters:Math.round(start),endMeters:Math.round(end)};
}

export function compareCommercialRoutes(primary,secondary,{primaryProvider=primary?.provider||'Primary provider',secondaryProvider=secondary?.provider||'Secondary provider'}={}){
 const primaryCritical=(primary?.criticalNotices||[]).length,secondaryCritical=(secondary?.criticalNotices||[]).length;
 const distanceDelta=relativeDelta(primary?.distanceMeters,secondary?.distanceMeters),durationDelta=relativeDelta(primary?.durationSeconds,secondary?.durationSeconds);
 const forward=routeSeparation(primary?.geometry,secondary?.geometry),reverse=routeSeparation(secondary?.geometry,primary?.geometry);
 const meanSeparation=Math.round((forward.meanMeters+reverse.meanMeters)/2),p95Separation=Math.max(forward.p95Meters,reverse.p95Meters),maxSeparation=Math.max(forward.maxMeters,reverse.maxMeters);
 const endpoints=endpointDelta(primary,secondary),reasons=[];
 const close=meanSeparation<=200&&p95Separation<=1000&&maxSeparation<=2000&&endpoints.startMeters<=150&&endpoints.endMeters<=150;
 const roads=roadOverlap(primary,secondary,close);
 const flags=[];
 if(!primary?.guidanceEligible||primaryCritical)flags.push('primaryBlocked');
 if(!secondary?.guidanceEligible||secondaryCritical)flags.push('secondaryBlocked');
 if(endpoints.startMeters>500||endpoints.endMeters>500)flags.push('accessPoints');
 if(distanceDelta>.12)flags.push('distance');
 if(durationDelta>.22)flags.push('time');
 if(meanSeparation>1500||p95Separation>5000||maxSeparation>30000)flags.push('geometry');
 if(roads.score<.35)flags.push('roadNames');
 // A near-identical stop pin can hide different ramps or terminal roads.
 // Require complete two-sided sampling before applying the 500 m hold.
 const approaches=approachGaps(primary?.geometry,secondary?.geometry);
 const separated=Object.values(approaches).some(g=>g?.samples===42&&g.maxMeters>500);
 if(separated)flags.push('approach');
 // Check apparently similar pairs at equal travel intervals. Dense street
 // vertices near the stops can mask a split across the middle of the trip.
 // This check can only add a hold. Other path and restriction flags stand.
 const middle=flags.every(f=>f==='roadNames')?middleGap(primary?.geometry,secondary?.geometry):null;
 const corridor=middle?.samples>=20&&middle.p95Meters>1000&&middle.within150Pct<50;
 if(corridor)flags.push('corridor');
 let status='aligned';
 if(!primary?.guidanceEligible||!secondary?.guidanceEligible||primaryCritical||secondaryCritical){status='blocked';reasons.push('At least one professional provider returned a critical restriction or non-guidance route.');}
 if(endpoints.startMeters>500||endpoints.endMeters>500){status='blocked';reasons.push('Provider routes do not share sufficiently close start and destination access points.');}
 if(distanceDelta>.35||meanSeparation>5000||p95Separation>12000||maxSeparation>30000){status='blocked';reasons.push('Provider routes materially diverge in distance or road geometry.');}
 else if(status!=='blocked'&&(distanceDelta>.12||durationDelta>.22||meanSeparation>1500||p95Separation>5000||roads.score<.35)){status='review';reasons.push('Provider routes differ enough to require parked comparison before guidance.');}
 if(separated){
  if(status==='aligned')status='review';
  reasons.push('The providers differ by more than 500 m near a stop. Confirm the truck entrance and approach while parked.');
 }
 if(corridor){
  if(status==='aligned')status='review';
  reasons.push('The providers use different roads through the middle of this trip. Confirm the truck corridor with dispatch.');
 }
 if(!reasons.length)reasons.push('The two professional route candidates are within the current alignment thresholds.');
 const confidence=status==='aligned'?'high':status==='review'?'limited':'blocked';
 return{
  schema:'dl-route-consensus/v1',status,confidence,checkedAt:new Date().toISOString(),
  providers:[primaryProvider,secondaryProvider],
  guidanceEligible:status==='aligned',
  metrics:{
   distanceDeltaPct:Math.round(distanceDelta*1000)/10,
   durationDeltaPct:Math.round(durationDelta*1000)/10,
   meanSeparationMeters:meanSeparation,
   p95SeparationMeters:p95Separation,
   maxSeparationMeters:maxSeparation,
   roadNameOverlapPct:Math.round(roads.score*1000)/10,
   endpointDeltaMeters:endpoints,
   approaches,...(middle?{middle}:{}),
   sampleCount:forward.samples+reverse.samples
  },
  roads,reasons,flags,
  notice:{
   code:status==='aligned'?'providerRoutesAligned':'providerRouteDisagreement',
   title:status==='aligned'?`Independent route cross-check aligned ${primaryProvider} with ${secondaryProvider}.`:`${primaryProvider} and ${secondaryProvider} did not agree closely enough for unattended guidance. Review both routes while parked.`,
   severity:status==='aligned'?'info':'critical',
   blocking:status!=='aligned'
  }
 };
}

export function applyRouteConsensus(primaryResult,secondaryResult,options={}){
 const comparison=compareCommercialRoutes(primaryResult?.route,secondaryResult?.route,options),route=primaryResult?.route||{},notices=[...(route.notices||[]),comparison.notice],criticalNotices=notices.filter(item=>item?.severity==='critical'||item?.blocking===true);
 return{
  ...primaryResult,
  route:{...route,notices,criticalNotices,guidanceEligible:Boolean(route.guidanceEligible)&&comparison.guidanceEligible,crossCheck:comparison},
  crossCheck:{
   ...comparison,
   secondary:{
    provider:secondaryResult?.route?.provider||options.secondaryProvider||'Secondary provider',
    distanceMeters:positive(secondaryResult?.route?.distanceMeters),
    durationSeconds:positive(secondaryResult?.route?.durationSeconds),
    guidanceEligible:Boolean(secondaryResult?.route?.guidanceEligible),
    ...(secondaryResult?.route?.truckCoverage?{truckCoverage:secondaryResult.route.truckCoverage}:{}),
    criticalNoticeCodes:(secondaryResult?.route?.criticalNotices||[]).map(n=>n.code).filter(Boolean).slice(0,12),
    criticalNoticeCount:(secondaryResult?.route?.criticalNotices||[]).length
   }
  }
 };
}
