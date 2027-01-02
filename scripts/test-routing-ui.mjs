import test from'node:test';
import assert from'node:assert/strict';
import{readFileSync}from'node:fs';
import{runInNewContext}from'node:vm';
import{reviewArrival,formatLocalDateTimeInput,hasBlockingRouteNotice,hasIndependentlyVerifiedGuidance,permittedModePresentation,truckRouteConsensusPath}from'../src/assets/routing/ui-core.mjs';

import{attachRouteSafetyRecord}from'../src/assets/routing/route-safety-record.mjs';
import{confirmDeparture}from'../src/assets/routing/departure-guard.mjs';
async function verifiedRoute(){
 const route={provider:'HERE',calculatedAt:new Date().toISOString(),geometry:[[41,-104],[41.01,-104]],steps:[{instruction:'Depart'}],
  guidanceEligible:true,criticalNotices:[],notices:[],crossCheck:{status:'aligned',guidanceEligible:true,providers:['HERE','TomTom']}};
 return (await attachRouteSafetyRecord({route},{},{safetyRecordTtlMinutes:5})).route;
}

test('expired, missing, blocked and mismatched records never unlock guidance',async()=>{
 const route=await verifiedRoute(),record=route.safetyRecord;
 assert.equal(hasIndependentlyVerifiedGuidance(route,Date.parse(record.expiresAt)-1),true);
 assert.equal(hasIndependentlyVerifiedGuidance(route,Date.parse(record.expiresAt)),false);
 assert.equal(hasIndependentlyVerifiedGuidance(route,Date.parse(record.generatedAt)-1),false);
 for(const safetyRecord of [null,{}, {...record,decision:'blocked'},{...record,expiresAt:'invalid'},
  {...record,blockers:['road']},{...record,verification:{...record.verification,configured:['HERE','here']}},
  {...record,route:{...record.route,provider:'unrelated'}}]){
  assert.equal(hasIndependentlyVerifiedGuidance({...route,safetyRecord}),false);
 }
});

test('a GPS fix can only confirm the same, still verified route',async()=>{
 let current=await verifiedRoute();
 const fix=()=>({coords:{latitude:41,longitude:-104,accuracy:5},timestamp:Date.now()});
 assert.equal((await confirmDeparture(current,()=>current,fix)).ok,true);
 const changed=await confirmDeparture(current,()=>current,()=>{current={...current};return fix();});
 assert.equal(changed.code,'reviewChanged');
 const expired=await confirmDeparture(current,()=>current,()=>{
  current.safetyRecord={...current.safetyRecord,expiresAt:new Date(0).toISOString()};return fix();
 });
 assert.equal(expired.code,'reviewChanged');
});

test('departure datetime keeps the device-local calendar date',()=>{
 const local=new Date(2026,9,19,23,45,0,0);
 assert.equal(formatLocalDateTimeInput(local),'2026-10-19T23:45');
 assert.equal(formatLocalDateTimeInput('not-a-date'),'');
});

test('permitted mode gives an explicit route-workflow action',()=>{
 const enabled=permittedModePresentation(true);
 assert.equal(enabled.buttonText,'Open permitted-load routing');
 assert.match(enabled.status,/import every state permit/i);
 assert.match(enabled.status,/border gaps/i);
 const standard=permittedModePresentation(false);
 assert.equal(standard.buttonText,'Build truck route');
});

test('any blocking or critical route notice prevents guidance independently of provider flag',()=>{
 assert.equal(hasBlockingRouteNotice(null),true);
 assert.equal(hasBlockingRouteNotice({guidanceEligible:false,notices:[]}),true);
 assert.equal(hasBlockingRouteNotice({guidanceEligible:true,criticalNotices:[{code:'blocked'}],notices:[]}),true);
 assert.equal(hasBlockingRouteNotice({guidanceEligible:true,criticalNotices:[],notices:[{severity:'critical'}]}),true);
 assert.equal(hasBlockingRouteNotice({guidanceEligible:true,criticalNotices:[],notices:[{blocking:true}]}),true);
 assert.equal(hasBlockingRouteNotice({guidanceEligible:true,criticalNotices:[],notices:[{severity:'warning'}]}),false);
});

test('web guidance requires an explicit aligned dual-provider result and no blocking notices',async()=>{
 const clear=await verifiedRoute();
 assert.equal(hasIndependentlyVerifiedGuidance(clear),true);
 for(const status of['review','blocked','single-provider',undefined])assert.equal(hasIndependentlyVerifiedGuidance({...clear,crossCheck:{status,guidanceEligible:true}}),false);
 assert.equal(hasIndependentlyVerifiedGuidance({...clear,crossCheck:{status:'aligned',guidanceEligible:false}}),false);
 assert.equal(hasIndependentlyVerifiedGuidance({...clear,guidanceEligible:false}),false);
 assert.equal(hasIndependentlyVerifiedGuidance({...clear,notices:[{blocking:true}]}),false);
 assert.equal(hasIndependentlyVerifiedGuidance({...clear,crossCheck:undefined}),false);
});

test('navigation requests consensus directly and keeps free, parked-only testing copy',()=>{
 const app=readFileSync(new URL('../src/assets/routing/app.mjs',import.meta.url),'utf8');
 const html=readFileSync(new URL('../src/navigation.html',import.meta.url),'utf8');
 assert.equal(truckRouteConsensusPath,'/api/truck-route-consensus');
 assert.match(app,/fetch\(truckRouteConsensusPath/);
 assert.match(app,/dispatchRouteResponse\(document,payload\)/);
 assert.match(app,/revision!==state\.requestRevision/);
 assert.doesNotMatch(app,/fetch\(['"]\/api\/truck-route['"]/);
 assert.doesNotMatch(html,/\$14\.99|Premium Truck Navigation/);
 assert.match(html,/test route planning while parked/i);
});

test('the guidance interlock settles after DOM mutations and keeps blocked routes locked',()=>{
 const script=readFileSync(new URL('../src/assets/routing/guidance-guard.mjs',import.meta.url),'utf8').replaceAll('export function','function');
 let dirty=false,observe,critical=false;
 const element=()=>{
  const attributes=new Map();
  return{dataset:{},classList:{toggle(){}},addEventListener(){},insertAdjacentElement(){dirty=true;},
   setAttribute(name,value){attributes.set(name,value);},getAttribute(name){return attributes.get(name)??null;},removeAttribute(name){attributes.delete(name);},
   get hidden(){return attributes.has('hidden');},set hidden(value){if(value)attributes.set('hidden','');else attributes.delete('hidden');dirty=true;},
   get disabled(){return attributes.has('disabled');},set disabled(value){if(value)attributes.set('disabled','');else attributes.delete('disabled');dirty=true;}
  };
 };
 const review=element(),notices=element(),start=element(),confirmed=element(),banner=element();
 const nodes={'#route-review':review,'#route-notices':notices,'#start-guidance':start,'#route-confirmed':confirmed,'#route-interlock-banner':banner};
 const document={readyState:'complete',querySelector:key=>key.startsWith('#route-notices ')?(critical?notices:null):nodes[key],addEventListener(){}};
 runInNewContext(script,{document,MutationObserver:class{constructor(callback){observe=callback;}observe(){}},window:{setInterval(){}},queueMicrotask(){},requestAnimationFrame(){}});
 const drain=()=>{
  for(let i=0;dirty&&i<8;i++){dirty=false;observe();}
  assert.equal(dirty,false,'the observer must not keep rewriting attributes it watches');
 };
 drain();assert.equal(banner.hidden,true);
 critical=true;dirty=true;drain();assert.equal(start.disabled,true);assert.equal(confirmed.disabled,true);assert.equal(banner.hidden,false);
 start.disabled=false;drain();assert.equal(start.disabled,true);
 critical=false;dirty=true;drain();assert.equal(confirmed.disabled,false);assert.equal(banner.hidden,true);
 assert.equal(start.disabled,true,'only the planner, not the interlock, may re-enable Start');
});

test('only an independently clear route gets a solid line and maneuver list',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const clear=await verifiedRoute();
 assert.equal(reviewPresentation(clear).showSteps,true);
 for(const route of [null,{...clear,crossCheck:{status:'review'}},{...clear,criticalNotices:[{code:'violatedAvoidUTurns'}]},{...clear,guidanceEligible:false}]){
  const view=reviewPresentation(route);
  assert.equal(view.showSteps,false);
  assert.ok(view.line.dashArray);
  assert.match(view.message,/Guidance locked/);
 }
 assert.match(reviewPresentation({...clear,criticalNotices:[{code:'violatedAvoidUTurns'}]}).message,/U-turn/);
});

test('separate navigation pages keep independent route state and ignore shared storage',async()=>{
 const a=await import('../src/assets/routing/ui-core.mjs?tab=one');
 const b=await import('../src/assets/routing/ui-core.mjs?tab=two');
 const first=await verifiedRoute(),second=await verifiedRoute();
 a.setReviewedRoute(first);b.setReviewedRoute(second);
 assert.equal(a.getReviewedRoute(),first);
 assert.equal(b.getReviewedRoute(),second);
 b.setReviewedRoute(null);
 assert.equal(b.getReviewedRoute(),null);
 assert.equal(a.getReviewedRoute(),first);
 for(const file of ['app','departure-guard','guidance-progress-guard','road-context-ui','guidance-event-bridge','route-incident-ui']){
  const source=readFileSync(new URL('../src/assets/routing/'+file+'.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(source,/dl-routing-last-candidate-v1/);
 }
});

test('the progress guard drops pending GPS callbacks after a route is replaced',async t=>{
 const {setReviewedRoute}=await import('../src/assets/routing/ui-core.mjs');
 const {installGuidanceProgressGuard}=await import('../src/assets/routing/guidance-progress-guard.mjs');
 const active=await verifiedRoute();
 let send,accepted=0,driving=true;
 const scope={navigator:{geolocation:{watchPosition(callback){send=callback;return 123;}}}};
 globalThis.window={addEventListener(){}};
 globalThis.document={addEventListener(){},dispatchEvent(){},querySelector(){return null},body:{classList:{contains:()=>driving,remove(){}}}};
 t.after(()=>{delete globalThis.document;delete globalThis.window;setReviewedRoute(null);});
 setReviewedRoute(active);
 assert.equal(installGuidanceProgressGuard({scope}),true);
 assert.equal(scope.navigator.geolocation.watchPosition(()=>accepted++),123);
 const fix={coords:{latitude:41,longitude:-104,accuracy:5},timestamp:Date.now()};
 send(fix);
 assert.equal(accepted,1);
 setReviewedRoute(await verifiedRoute());
 send(fix);
 assert.equal(accepted,1);
 driving=false;
 send(fix);
 assert.equal(accepted,1);
});

test('parked review explains secondary-only blockers and rejects contradictory clearance',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const route=await verifiedRoute();
 route.crossCheck.secondary={criticalNoticeCodes:['violatedAvoidUTurns']};
 assert.equal(hasIndependentlyVerifiedGuidance(route),false);
 assert.match(reviewPresentation(route).message,/U-turn/);
 route.crossCheck={status:'review',flags:['roadNames']};
 assert.match(reviewPresentation(route).message,/ramps/);
 route.crossCheck.flags.push('geometry');
 assert.match(reviewPresentation(route).message,/paths/);
 assert.equal(reviewPresentation(route).showSteps,false);
});

test('scheduled arrival starts at the chosen departure and shows the date across midnight',()=>{
 const now=new Date(2027,0,1,10,0).getTime();
 const departure=new Date(2027,0,2,23,45).toISOString();
 assert.equal(reviewArrival(departure,1800,now),new Date(2027,0,3,0,15).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}));
 assert.equal(reviewArrival(null,3600,now),new Date(2027,0,1,11,0).toLocaleString([],{hour:'numeric',minute:'2-digit'}));
 assert.equal(reviewArrival('invalid',600,now),'—');
 assert.equal(reviewArrival(departure,-1,now),'—');
});
