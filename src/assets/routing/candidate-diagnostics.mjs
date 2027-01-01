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
function summarize({rank,result},issuesOnly=false){
 const {geometry=[],steps=[],criticalNotices=[],distanceMeters:length,durationSeconds:time}=result.route;
 const start=geometry[0],end=geometry.at(-1);
 const issues=[];
 function mark(code,index,reportedRoad){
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
 return{rank,length,time,start:point(start),end:point(end),issues,roads:[...roads.values()].sort((a,b)=>b.meters-a.meters)};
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
 return{here:here.map(c=>summarize(c)),tomtom:tomtom.map(c=>summarize(c)),firstPairGaps:[furthest(a,b),furthest(b,a)]};
}

// A parked-review hint about the displayed pair only. Use straight-line
// distances to both endpoints. Never infer an entrance, change the route
// or expose a discarded route's coordinates to the client.
export function accessReview(first,second){
 const uTurns=new Set(),restrictions=new Set();
 for(const result of [first,second]){
  const {issues}=summarize({rank:1,result},true);
  for(const issue of issues){
   const {code,fromStart,fromEnd}=issue;
   const group=code==='violatedAvoidUTurns'?uTurns:
    ['violatedVehicleRestriction','violatedBlockedRoad','officialCommercialRoadProhibition'].includes(code)?restrictions:null;
   if(!group||!Number.isFinite(fromStart)||!Number.isFinite(fromEnd))continue;
   if(fromStart<=500&&fromEnd>500)group.add('origin');
   if(fromEnd<=500&&fromStart>500)group.add('destination');
  }
 }
 if(!uTurns.size&&!restrictions.size)return undefined;
 return{uTurns:[...uTurns],restrictions:[...restrictions]};
}
