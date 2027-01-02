// Opt-in preview diagnostics only. Summarize the provider responses already
// in memory. No turn instructions, full alternative paths or raw payloads.
import{distanceMeters,nearestGeometryDistance}from'./core.mjs';
const label=value=>typeof value==='string'?value.slice(0,80):'';
const point=p=>Array.isArray(p)&&p.length>=2&&p.slice(0,2).every(Number.isFinite)?p.slice(0,2).map(v=>Number(v.toFixed(4))):null;
function roadAt(steps,index){
 let road='';
 for(const s of steps){
  if(s.geometryIndex>index)break;
  if(s.road)road=label(s.road);
 }
 return road;
}
// An overpass or a loop may return close to a stop much later in the trip.
// Measure along the displayed path and stop walking after the first 500 m.
function nearStop(geometry,index,increment){
 if(!Number.isInteger(index)||!point(geometry[index]))return false;
 let length=0;
 for(let i=index+increment;i>=0&&i<geometry.length;i+=increment){
  if(!point(geometry[i]))return false;
  length+=distanceMeters(geometry[i-increment],geometry[i]);
  if(!Number.isFinite(length)||length>500)return false;
 }
 return true;
}
function summarize({rank,result},issuesOnly=false){
 const {geometry=[],steps=[],criticalNotices=[],distanceMeters:length,durationSeconds:time}=result.route;
 const start=geometry[0],end=geometry.at(-1);
 const issues=[];
 function mark(code,index,reportedRoad){
  if(issuesOnly){
   issues.push({code,origin:nearStop(geometry,index,-1),destination:nearStop(geometry,index,1)});
   return;
  }
  const here=geometry[index];
  issues.push({code:label(code),location:point(here),road:label(reportedRoad)||(here?roadAt(steps,index):null),
   fromStart:here?Math.round(distanceMeters(here,start)):null,fromEnd:here?Math.round(distanceMeters(here,end)):null});
 }
 for(const item of criticalNotices.slice(0,12)){
  if(item.code==='violatedAvoidUTurns'){
   const turns=steps.filter(s=>/^(make_)?uturn$/i.test(s.action)).slice(0,4);
   for(const turn of turns)mark(item.code,turn.geometryIndex);
   if(turns.length)continue;
  }
  mark(item.code,item.geometryIndex,item.road);
 }
 if(issuesOnly===true)return{issues};
 // Unordered street inventory with numbered road references and the
 // endpoints of the longest named leg. No step-by-step directions.
 const roads=new Map();
 for(const [i,s] of steps.entries()){
  const name=label(s.road);
  if(!name||(!roads.has(name)&&roads.size>=80))continue;
  const entry=roads.get(name)||{name,refs:[],meters:0,longest:0};
  entry.refs=[...new Set([...entry.refs,...(s.roadNumbers||[]).map(label)])].slice(0,6);
  const meters=Math.max(0,Math.round(s.lengthMeters||0));
  entry.meters+=meters;
  if(meters>entry.longest){
   entry.longest=meters;
   entry.start=point(geometry[s.geometryIndex]);entry.end=point(geometry[steps[i+1]?.geometryIndex]);
  }
  roads.set(name,entry);
 }
 const coverage=result.route.truckCoverage;
 return{rank,length,time,...(coverage?{truckCoverage:coverage}:{}),start:point(start),end:point(end),issues,roads:[...roads.values()].sort((a,b)=>b.meters-a.meters)};
}
function furthest(source,target){
 const path=source.geometry,other=target.geometry;
 if(!path?.length||!other?.length)return null;
 let best=null;
 const count=Math.min(path.length,96);
 for(let i=0;i<count;i++){
  const index=Math.round(i*(path.length-1)/Math.max(1,count-1)),near=nearestGeometryDistance(path[index],other);
  if(!Number.isFinite(near.distance)||near.distance<=(best?.meters??-1))continue;
  best={meters:near.distance,road:roadAt(source.steps,index),location:point(path[index]),across:roadAt(target.steps,near.index),other:point(other[near.index])};
 }
 return best?{...best,meters:Math.round(best.meters)}:null;
}
export function candidateDiagnostics(here,tomtom){
 const a=here[0].result.route,b=tomtom[0].result.route;
 return{here:here.map(c=>summarize(c)),tomtom:tomtom.map(c=>summarize(c)),firstPairGaps:[furthest(a,b),furthest(b,a)],approaches:[]};
}

// Compare the first and last two kilometres separately. A long, shared
// highway can dominate the full-trip samples and hide a different exit.
// Only report aggregate gaps on the preview. Never award route eligibility.
function approach(path,reverse){
 if(!Array.isArray(path)||path.length<2)return null;
 const at=i=>path[reverse?path.length-1-i:i];
 const points=[at(0)],samples=[at(0)];
 let length=0,next=100;
 // Include extra target geometry to avoid an artificial cutoff when one
 // provider takes a longer approach. Sample at equal distances along it.
 for(let i=1;i<path.length&&length<3000;i++){
  const a=at(i-1),b=at(i);
  if(!point(a)||!point(b))return null;
  const gap=distanceMeters(a,b);
  if(!Number.isFinite(gap)||Math.abs(a[1]-b[1])>180)return null;
  if(!gap)continue;
  while(next<=2000&&next<=length+gap){
   const t=(next-length)/gap;
   samples.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);
   next+=100;
  }
  points.push(b);
  length+=gap;
 }
 return samples.length>1?{points,samples}:null;
}
function projectedGap(p,path){
 const scale=Math.cos(p[0]*Math.PI/180);
 let best=Infinity;
 for(let j=1;j<path.length;j++){
  const a=path[j-1],b=path[j];
  const x=(a[1]-p[1])*scale,y=a[0]-p[0],dx=(b[1]-a[1])*scale,dy=b[0]-a[0];
  const f=Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
  best=Math.min(best,(x+dx*f)**2+(y+dy*f)**2);
 }
 return Math.sqrt(best)*111195;
}
export function approachGaps(left,right){
 const compare=reverse=>{
  const a=approach(left,reverse),b=approach(right,reverse);
  if(!a||!b)return null;
  const gaps=[...a.samples.map(p=>projectedGap(p,b.points)),...b.samples.map(p=>projectedGap(p,a.points))];
  return{samples:gaps.length,maxMeters:Math.round(Math.max(...gaps))};
 };
 return{origin:compare(false),destination:compare(true)};
}

// A passenger terminal road at the requested stop is a reason to ask
// about receiving, not a statement of truck legality. Only inspect the
// displayed pair. Don't classify cargo terminals, signs or through trips.
// https://www.flychicago.com/ohare/tofrom/dropoff/pages/default.aspx
// https://www.massport.com/sites/default/files/2025-01/2025-01-07-SC-Tenant-Handling-Map.pdf
const passengerAreas=[
 {south:41.967,north:41.990,west:-87.919,east:-87.878,
  name:/^(?:departures|arrivals|terminal [1235](?: departures| arrivals)?)$/i},
 {south:42.356,north:42.374,west:-71.032,east:-71.008,
  name:/^(?:departures aircraft|arrivals aircraft|terminal [abce](?: departures| arrivals)?)$/i}
];
function passengerEnds({geometry,steps}){
 if(!Array.isArray(geometry)||geometry.length<2||!Array.isArray(steps))return [];
 const ends=[];
 for(const [side,idx] of [['origin',0],['destination',geometry.length-1]]){
  for(const area of passengerAreas){
   const inside=p=>Array.isArray(p)&&p.slice(0,2).every(Number.isFinite)&&p[0]>=area.south&&p[0]<=area.north&&p[1]>=area.west&&p[1]<=area.east;
   if(!inside(geometry[idx]))continue;
   // Follow the path from this end. A nearby overpass earlier in the
   // journey must not be counted as an approach to the facility.
   const increment=idx===0?1:-1;
   let limit=idx,length=0;
   for(let j=idx+increment;j>=0&&j<geometry.length;j+=increment){
    if(!point(geometry[j]))break;
    length+=distanceMeters(geometry[j-increment],geometry[j]);
    if(!Number.isFinite(length)||length>2000)break;
    limit=j;
   }
   if(steps.some(s=>s&&!s.signOnly&&Number.isInteger(s.geometryIndex)&&
    s.geometryIndex>=Math.min(idx,limit)&&s.geometryIndex<=Math.max(idx,limit)&&
    inside(geometry[s.geometryIndex])&&area.name.test(String(s.road||'').trim()))){
    ends.push(side);break;
   }
  }
 }
 return ends;
}

// A parked-review hint about the displayed pair only. The diagnostics
// retain straight-line distances. Never infer an entrance, change the route
// or expose a discarded route's coordinates to the client.
export function accessReview(first,second){
 const uTurns=new Set(),restrictions=new Set(),passengerTerminals=new Set();
 for(const result of [first,second]){
  for(const side of passengerEnds(result.route))passengerTerminals.add(side);
  const {issues}=summarize({rank:1,result},true);
  for(const issue of issues){
   const {code,origin,destination}=issue;
   const group=code==='violatedAvoidUTurns'?uTurns:
    ['violatedVehicleRestriction','violatedBlockedRoad','officialCommercialRoadProhibition'].includes(code)?restrictions:null;
   if(!group||origin===destination)continue;
   group.add(origin?'origin':'destination');
  }
 }
 if(!uTurns.size&&!restrictions.size&&!passengerTerminals.size)return undefined;
 return{uTurns:[...uTurns],restrictions:[...restrictions],
  ...(passengerTerminals.size?{passengerTerminals:[...passengerTerminals]}:{})};
}

// Compare equal-distance samples outside the two terminal zones. This
// diagnostic does not vote for a route or replace any full-route test.
function middleSamples(path) {
 if(!Array.isArray(path)||path.length<2)return [];
 const chain=[0];
 for(let i=1;i<path.length;i++){
  if(!point(path[i-1])||!point(path[i])||Math.abs(path[i-1][1]-path[i][1])>180)return [];
  chain.push(chain[i-1]+distanceMeters(path[i-1],path[i]));
 }
 const span=chain.at(-1)-4000;
 if(!(span>0))return [];
 const count=Math.min(128,Math.ceil(span/200)),samples=[];
 let j=1;
 for(let i=0;i<count;i++){
  const at=2000+span*(i+.5)/count;
  while(j<chain.length&&chain[j]<at)j++;
  if(j===chain.length)return [];
  const t=(at-chain[j-1])/(chain[j]-chain[j-1]);
  samples.push([0,1].map(k=>path[j-1][k]+t*(path[j][k]-path[j-1][k])));
 }
 return samples;
}
function compareMiddle(left,right,a,b){
 if(!a.length||!b.length)return null;
 const gaps=[...a.map(p=>projectedGap(p,right)),...b.map(p=>projectedGap(p,left))].sort((x,y)=>x-y);
 return{samples:gaps.length,maxMeters:Math.round(gaps.at(-1)),p95Meters:Math.round(gaps[Math.ceil(.95*gaps.length)-1]),
  within150Pct:Math.round(1000*gaps.filter(x=>x<=150).length/gaps.length)/10};
}

export function middleGap(left,right){
 return compareMiddle(left,right,middleSamples(left),middleSamples(right));
}

// Opt-in parked review only. Compare every returned pair, including vetoed
// candidates, so a restricted route cannot masquerade as a solution.
// Sample each path once. Publish aggregate distances, never a fallback path.
export function compareCandidateZones(here,tomtom,pairs){
 const prepare=({rank,result})=>{
  const path=result.route.geometry;
  return {rank,path,samples:middleSamples(path)};
 };
 const left=here.map(prepare),right=tomtom.map(prepare),zones=[];
 for(const b of right)for(const a of left){
  const pair=pairs.find(p=>p.ranks[0]===a.rank&&p.ranks[1]===b.rank);
  if(!pair)continue;
  const veto=pair.status==='ineligible'||pair.primaryCodes.length>0||pair.secondaryCodes.length>0||
   pair.flags.includes('primaryBlocked')||pair.flags.includes('secondaryBlocked');
  zones.push({ranks:pair.ranks,veto,...(pair.metrics?.approaches??approachGaps(a.path,b.path)),
   middle:pair.metrics?.middle??compareMiddle(a.path,b.path,a.samples,b.samples)});
 }
 return zones;
}

function sharedGaps(comparable){
 if(!comparable.length)return {pairs:0};
 const out={pairs:comparable.length};
 for(const side of ['origin','destination']){
  if(comparable.every(z=>z[side]?.samples===42&&Number.isSafeInteger(z[side].maxMeters)&&z[side].maxMeters>500))
   out[side]=Math.min(...comparable.map(z=>z[side].maxMeters));
 }
 // Use the full-route review threshold only as a hint. The path and
 // restriction checks remain authoritative, even for a very small gap.
 if(comparable.every(z=>Number.isSafeInteger(z.middle?.samples)&&z.middle.samples>=20&&Number.isSafeInteger(z.middle.p95Meters)&&z.middle.p95Meters>5000))
  out.middle=Math.min(...comparable.map(z=>z.middle.p95Meters));
 return out;
}

export function persistentGaps(zones){
 return sharedGaps(zones.filter(z=>!z.veto));
}

// Keep excluded paths out of the consensus and its comparable-pair count.
// If nothing survives, report only issues common to every measured pair.
export function excludedPairGaps(zones){
 if(zones.length<2||!zones.every(z=>z.veto===true))return;
 const gaps=sharedGaps(zones);
 if(gaps.origin||gaps.destination||gaps.middle)return gaps;
}
