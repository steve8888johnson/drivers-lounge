import test from'node:test';
import assert from'node:assert/strict';
import{calculateConsensusTruckRoute}from'../api/truck-route-consensus.mjs';
import{distanceMeters}from'../src/assets/routing/core.mjs';
import{readRoutingPolicy}from'../src/assets/routing/routing-policy.mjs';

const providers=[{id:'here',label:'HERE Routing API v8',key:'here-secret'},{id:'tomtom',label:'TomTom Routing API v1',key:'tomtom-secret'}];
const previewPolicy=readRoutingPolicy({VERCEL_ENV:'preview'}),productionPolicy=readRoutingPolicy({VERCEL_ENV:'production'});
const start=[41.14,-104.82],end=[39.78,-104.85];
const geometry=Array.from({length:20},(_,index)=>{const ratio=index/19;return[start[0]+(end[0]-start[0])*ratio,start[1]+(end[1]-start[1])*ratio]});
const routeDistance=Math.round(geometry.slice(1).reduce((sum,point,index)=>sum+distanceMeters(geometry[index],point),0));
const makeResult=(provider,overrides={})=>({
 origin:{lat:start[0],lng:start[1],label:'Exact origin',resultType:'coordinate',confidence:1},
 destination:{lat:end[0],lng:end[1],label:'Exact destination',resultType:'coordinate',confidence:1},
 profileWarnings:[],
 route:{provider,calculatedAt:new Date().toISOString(),guidanceEligible:true,distanceMeters:routeDistance,durationSeconds:7200,geometry,steps:[{road:'I-25',instruction:'Depart',geometryIndex:0},{road:'I-25',instruction:'Continue',geometryIndex:10},{road:'I-25',instruction:'Arrive',geometryIndex:19}],notices:[],criticalNotices:[],...overrides}
});

test('single configured provider returns an explicit unverified cross-check state',async()=>{
 const calculator=async()=>makeResult('TomTom Routing API v1');
 const result=await calculateConsensusTruckRoute({origin:{address:'A'},destination:{address:'B'}},{calculator,providers:[providers[1]],policy:previewPolicy});
 assert.equal(result.crossCheck.status,'single-provider');
 assert.equal(result.route.guidanceEligible,false);
 assert.equal(result.crossCheck.guidanceEligible,false);
 assert.equal(result.route.safetyRecord.decision,'blocked');
 assert.ok(result.route.safetyRecord.blockers.includes('singleProviderRoute'));
 assert.ok(result.route.geometry.length>=2);
 assert.equal(result.route.notices.at(-1).code,'singleProviderRoute');
 assert.equal(result.integrityAudit.status,'clear');
 assert.equal(JSON.stringify(result).includes('tomtom-secret'),false);
});

test('production policy blocks a single-provider route candidate',async()=>{
 const calculator=async()=>makeResult('TomTom Routing API v1');
 const result=await calculateConsensusTruckRoute({origin:{address:'A'},destination:{address:'B'}},{calculator,providers:[providers[1]],policy:productionPolicy});
 assert.equal(result.crossCheck.status,'single-provider');
 assert.equal(result.route.guidanceEligible,false);
 assert.equal(result.route.criticalNotices.at(-1).code,'independentCrossCheckRequired');
});

test('two aligned providers return a high-confidence route candidate',async()=>{
 const calls=[];
 const calculator=async(input,{providers:selected})=>{
  calls.push({input,provider:selected[0].id});
  if(selected[0].id==='here')return makeResult('HERE Routing API v8');
  const secondaryGeometry=geometry.map(([lat,lng],index)=>index===0||index===geometry.length-1?[lat,lng]:[lat+0.0003,lng]);
  return makeResult('TomTom Routing API v1',{distanceMeters:Math.round(routeDistance*1.02),durationSeconds:7350,geometry:secondaryGeometry});
 };
 const result=await calculateConsensusTruckRoute({origin:{address:'A'},destination:{address:'B'},profile:{}},{calculator,providers,policy:previewPolicy});
 assert.equal(calls.length,2);
 assert.equal(calls[1].input.origin.lat,start[0]);
 assert.equal(calls[1].input.destination.lng,end[1]);
 assert.equal(result.crossCheck.status,'aligned');
 assert.equal(result.route.guidanceEligible,true);
 const {hasIndependentlyVerifiedGuidance}=await import('../src/assets/routing/ui-core.mjs');
 assert.equal(hasIndependentlyVerifiedGuidance(JSON.parse(JSON.stringify(result.route))),true);
 assert.equal(result.crossCheck.primaryIntegrity.status,'clear');
 assert.equal(result.crossCheck.secondaryIntegrity.status,'clear');
 assert.equal(JSON.stringify(result).includes('here-secret'),false);
});

test('provider disagreement fails closed',async()=>{
 const calculator=async(input,{providers:selected})=>selected[0].id==='here'?makeResult('HERE Routing API v8'):makeResult('TomTom Routing API v1',{distanceMeters:190000,durationSeconds:9000,geometry:[[start[0],start[1]],[40.4,-99],[end[0],end[1]]],steps:[{road:'US-287',geometryIndex:0},{road:'US-287',geometryIndex:2}]});
 const result=await calculateConsensusTruckRoute({origin:{address:'A'},destination:{address:'B'}},{calculator,providers,policy:previewPolicy});
 assert.equal(result.crossCheck.status,'blocked');
 assert.equal(result.route.guidanceEligible,false);
 assert.ok(result.route.criticalNotices.some(item=>item.code==='providerRouteDisagreement'));
});

const hereUTurn={code:'violatedAvoidUTurns',severity:'critical',blocking:true};
const blockedPrimary=()=>makeResult(providers[0].label,{providerRouteId:'first',guidanceEligible:false,notices:[hereUTurn],criticalNotices:[hereUTurn]});
const alternative=(rank,overrides={})=>({rank,result:makeResult(providers[0].label,{providerRouteId:`alternate-${rank}`,...overrides})});

test('a HERE alternative can only replace the primary after both route audits and TomTom consensus',async()=>{
 const calls=[];
 const calculator=async(_,{providers:[provider],includeHereAlternatives})=>{
  calls.push({id:provider.id,includeHereAlternatives});
  if(provider.id==='tomtom')return makeResult(provider.label);
  return{...blockedPrimary(),alternatives:[alternative(2,{durationSeconds:0}),alternative(3)]};
 };
 const result=await calculateConsensusTruckRoute({},{calculator,providers,policy:productionPolicy});
 assert.deepEqual(calls,[{id:'here',includeHereAlternatives:true},{id:'tomtom',includeHereAlternatives:undefined}]);
 assert.equal(result.route.providerRouteId,'alternate-3');
 assert.equal(result.crossCheck.status,'aligned');
 assert.equal(result.crossCheck.selectedPrimaryRank,3);
 assert.equal(result.route.crossCheck.selectedPrimaryRank,3);
 assert.equal(result.route.guidanceEligible,true);
 assert.equal(result.alternatives,undefined);
});

test('an uncleared alternative or a blocked TomTom result keeps the original U-turn warning and blocks guidance',async()=>{
 for(const outcome of ['restricted HERE alternative','different corridor','blocked TomTom','TomTom unavailable']){
  const calculator=async(_,{providers:[provider]})=>{
   if(provider.id==='here')return{...blockedPrimary(),alternatives:[alternative(2,outcome==='restricted HERE alternative'?{guidanceEligible:false,notices:[hereUTurn],criticalNotices:[hereUTurn]}:outcome==='different corridor'?{steps:[{road:'US-287',geometryIndex:0}]}:{})]};
   if(outcome==='TomTom unavailable')throw Error('provider unavailable');
   return makeResult(provider.label,outcome==='blocked TomTom'?{guidanceEligible:false,notices:[hereUTurn],criticalNotices:[hereUTurn]}:{});
  };
  const result=await calculateConsensusTruckRoute({},{calculator,providers,policy:productionPolicy});
  assert.equal(result.route.providerRouteId,'first',outcome);
  assert.equal(result.route.guidanceEligible,false,outcome);
  assert.ok(result.route.criticalNotices.some(notice=>notice.code==='violatedAvoidUTurns'),outcome);
 }
});

test('the aligned original route is preferred over an alternative',async()=>{
 const calculator=async(_,{providers:[provider]})=>provider.id==='here'?{...makeResult(provider.label,{providerRouteId:'first'}),alternatives:[alternative(2)]}:makeResult(provider.label);
 const result=await calculateConsensusTruckRoute({},{calculator,providers,policy:productionPolicy});
 assert.equal(result.route.providerRouteId,'first');
 assert.equal(result.crossCheck.status,'aligned');
});

test('secondary provider outage blocks guidance instead of silently accepting primary',async()=>{
 const calculator=async(input,{providers:selected})=>{if(selected[0].id==='tomtom')throw Object.assign(Error('secondary timeout'),{statusCode:503});return makeResult('HERE Routing API v8');};
 const result=await calculateConsensusTruckRoute({origin:{address:'A'},destination:{address:'B'}},{calculator,providers,policy:previewPolicy});
 assert.equal(result.crossCheck.status,'blocked');
 assert.equal(result.route.guidanceEligible,false);
 assert.equal(result.route.criticalNotices.at(-1).code,'secondaryProviderUnavailable');
});

test('no configured provider fails closed',async()=>{
 await assert.rejects(()=>calculateConsensusTruckRoute({}, {providers:[],calculator:async()=>null}),/not configured/i);
});

test('both alternatives require independent safety checks and neither original warning is silently dropped on failure',async()=>{
 for(const usable of [true,false]){
  const calculator=async(_,{providers:[p],includeTomTomAlternatives})=>{
   if(p.id==='here')return {...blockedPrimary(),alternatives:[alternative(2)]};
   assert.equal(includeTomTomAlternatives,true);
   return {...makeResult(p.label,{guidanceEligible:false,criticalNotices:[hereUTurn],notices:[hereUTurn]}),alternatives:[
    {rank:2,result:makeResult(p.label,{durationSeconds:0})},
    {rank:3,result:makeResult(p.label,{steps:[{road:'Interstate Highway 25 S',geometryIndex:0},{road:'I-25',geometryIndex:19}],guidanceEligible:usable,criticalNotices:usable?[]:[hereUTurn],notices:usable?[]:[hereUTurn]})}
   ]};
  };
  const result=await calculateConsensusTruckRoute({},{calculator,providers,policy:productionPolicy});
  assert.equal(result.route.guidanceEligible,usable);
  assert.equal(result.route.providerRouteId,usable?'alternate-2':'first');
  assert.equal(result.crossCheck.selectedSecondaryRank,usable?3:undefined);
  assert.equal(result.route.criticalNotices.some(n=>n.code==='violatedAvoidUTurns'),!usable);
 }
});

test('pair diagnostics preserve both provider blockers without scoring ineligible alternatives',async()=>{
 const restricted={code:'nonTruckSection',severity:'critical',blocking:true};
 const calculator=async(_,{providers:[provider]})=>provider.id==='here'
  ?{...blockedPrimary(),alternatives:[alternative(2)]}
  :makeResult(provider.label,{guidanceEligible:false,notices:[restricted],criticalNotices:[restricted]});
 const {route,crossCheck}=await calculateConsensusTruckRoute({},{calculator,providers,policy:previewPolicy});
 assert.equal(route.guidanceEligible,false);
 assert.deepEqual(crossCheck.secondary.criticalNoticeCodes,['nonTruckSection']);
 const [first,next]=crossCheck.pairEvidence;
 assert.deepEqual(first.primaryCodes,['violatedAvoidUTurns']);
 assert.deepEqual(next.secondaryCodes,['nonTruckSection']);
 assert.equal(next.status,'ineligible');
 assert.equal(next.metrics,undefined);
 assert.deepEqual(next.ranks,[2,1]);
 assert.doesNotMatch(JSON.stringify(crossCheck.pairEvidence),/secret|geometryIndex/);
});

test('diagnostics require an opt-in on preview and never bypass a restriction',async()=>{
 const calculator=async(_,{providers:[p]})=>p.id==='here'?blockedPrimary():makeResult(p.label);
 for(const [policy,previewDiagnostics,expected] of [[previewPolicy,false,false],[productionPolicy,true,false],[previewPolicy,true,true]]){
  const response=await calculateConsensusTruckRoute({previewDiagnostics},{calculator,providers,policy});
  assert.equal(Boolean(response.previewDiagnostics),expected);
  assert.equal(response.route.guidanceEligible,false);
  assert.equal(response.route.safetyRecord.decision,'blocked');
  if(expected){
   assert.equal(response.previewDiagnostics.here[0].issues[0].code,'violatedAvoidUTurns');
   assert.equal(response.previewDiagnostics.tomtom[0].rank,1);
   assert.deepEqual(response.previewDiagnostics.approaches[0].ranks,[1,1]);
   assert.doesNotMatch(JSON.stringify(response.previewDiagnostics.approaches),/location|coordinate|latitude|longitude/);
   assert.doesNotMatch(JSON.stringify(response.previewDiagnostics),/instruction|geometry|secret|Depart/);
  }
 }
});

test('approach diagnostics measure road segments independently of vertex density and stay local to each stop',async()=>{
 const {approachGaps}=await import('../src/assets/routing/candidate-diagnostics.mjs');
 const a=Array.from({length:121},(_,i)=>[40+i*.001,-80]);
 const sparse=a.filter((_,i)=>i%10===0);
 assert.deepEqual(approachGaps(a,sparse),{origin:{samples:42,maxMeters:0},destination:{samples:42,maxMeters:0}});
 const b=a.map(([lat,lon],i)=>[lat,i>108&&i<120?lon+.005:lon]);
 const result=approachGaps(a,b);
 assert.equal(result.origin.maxMeters,0);
 assert.ok(result.destination.maxMeters>400&&result.destination.maxMeters<450);
 assert.deepEqual(result,approachGaps(b,a));
 assert.deepEqual(approachGaps([],b),{origin:null,destination:null});
 assert.equal(approachGaps(a,[null,a[0]]).origin,null);
 assert.equal(approachGaps(a,[a[0],a[0]]).origin,null);
});

test('preview checks late alternatives without trusting client limits or skipping either route audit',async()=>{
 for(const policy of [previewPolicy,productionPolicy])for(const blocked of [true,false]){
  const calls=[];
  const calculator=async(_,{providers:[p],expanded})=>{
   calls.push(expanded);
   const last=p.id==='here'?7:6;
   const alternatives=Array.from({length:last},(_,i)=>({rank:i+2,result:makeResult(p.label,
    i+2<last?{durationSeconds:0}:blocked&&p.id==='tomtom'&&i+2===last?{guidanceEligible:false,notices:[hereUTurn],criticalNotices:[hereUTurn]}:{})}));
   return {...makeResult(p.label,{durationSeconds:0}),alternatives};
  };
  const {crossCheck,route}=await calculateConsensusTruckRoute({expanded:true,previewDiagnostics:true},{providers,calculator,policy});
  const preview=policy===previewPolicy;
  assert.deepEqual(calls,[preview,preview]);
  assert.equal(route.guidanceEligible,preview&&!blocked);
  assert.equal(crossCheck.pairEvidence.length,preview?42:9);
  if(preview&&!blocked)assert.deepEqual([crossCheck.selectedPrimaryRank,crossCheck.selectedSecondaryRank],[7,6]);
  else assert.equal(route.safetyRecord.decision,'blocked');
 }
});

test('parked review locates restrictions and U-turns on the displayed pair, never promoting it',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const blocked=(p,i,code)=>{
  const notice={code,severity:'critical',blocking:true,geometryIndex:i};
  return makeResult(p.label,{guidanceEligible:false,criticalNotices:[notice],notices:[notice]});
 };
 for(const [a,b,text] of [[0,19,/both stops/],[1,19,/the destination/],[0,15,/the origin/],[10,10,/A U-turn was flagged/],[undefined,undefined,/A U-turn was flagged/]]){
  const calculator=async(_,{providers:[p]})=>blocked(p,p.id==='here'?a:b,hereUTurn.code);
  const {route}=await calculateConsensusTruckRoute({},{calculator,providers,policy:previewPolicy});
  assert.match(reviewPresentation(route).message,text);
  assert.equal(reviewPresentation(route).showSteps,false);
  assert.equal(route.safetyRecord.decision,'blocked');
  assert.doesNotMatch(JSON.stringify(route.crossCheck.accessReview||{}),/location|geometry|latitude|longitude/);
 }
 const calculator=async(_,{providers:[p]})=>p.id==='here'?blocked(p,0,'violatedVehicleRestriction'):blocked(p,19,hereUTurn.code);
 const {route}=await calculateConsensusTruckRoute({},{calculator,providers,policy:previewPolicy});
 assert.match(reviewPresentation(route).message,/restriction.*origin/);
});

test('middle samples distinguish a terminal disagreement from a sustained corridor difference',async()=>{
 const {middleGap}=await import('../src/assets/routing/candidate-diagnostics.mjs');
 const a=[[40,-75],[40.2,-75]],b=[[40,-75],[40.004,-75.006],[40.009,-75],[40.2,-75]];
 assert.equal(middleGap(a,b).maxMeters,0);
 assert.equal(middleGap(a,a).within150Pct,100);
 assert.equal(middleGap(a,[[40,-75],[40.01,-75]]),null);
 const c=[[40,-75],[40.1,-74.95],[40.2,-75]];
 assert.ok(middleGap(a,c).p95Meters>3000);
 assert.deepEqual(middleGap(a,c),middleGap(c,a));
});
test('separate preview geocoding reports a mismatch without moving either route',async()=>{
 let calls=0;
 const geocoder=async(stop,p)=>{
  assert.equal(p.id,'tomtom');calls++;
  if(stop.address==='end')throw Error('secret provider detail');
  return {lat:start[0]+.01,lng:start[1],label:'private',resultType:'Point Address',confidence:.9};
 };
 const calculator=async(input,{providers:[p]})=>{
  if(p.id==='tomtom')assert.equal(input.origin.lat,start[0]);
  return makeResult(p.label,{guidanceEligible:false});
 };
 for(const [policy,previewAddressAudit] of [[productionPolicy,true],[previewPolicy,false],[previewPolicy,true]]){
  const r=await calculateConsensusTruckRoute({origin:{address:'start'},destination:{address:'end'},previewDiagnostics:true,previewAddressAudit},{providers,policy,calculator,geocoder});
  const a=r.previewDiagnostics?.addresses;
  if(policy===previewPolicy&&previewAddressAudit){
   assert.ok(a.origin.meters>1000);assert.equal(a.destination.status,'unavailable');
   assert.doesNotMatch(JSON.stringify(a),/secret|private|start|label/);
  }else assert.equal(a,undefined);
  assert.equal(r.route.guidanceEligible,false);
 }
 assert.equal(calls,2);
});

test('same-pin alignment cannot override a failed address check, including on an alternate',async()=>{
 const {hasIndependentlyVerifiedGuidance}=await import('../src/assets/routing/ui-core.mjs');
 for(const alternate of [true,false])for(const issue of ['far','timeout','street','low','clear']){
  let calls=0;
  const geocoder=async()=>{
   calls++;
   if(issue==='timeout')throw Error('private message');
   return {lat:start[0]+(issue==='far'?.01:0),lng:start[1],confidence:issue==='low'?.4:.95,resultType:issue==='street'?'Street':'Point Address'};
  };
  const calculator=async(_,{providers:[p]})=>alternate&&p.id==='here'?
   {...blockedPrimary(),alternatives:[alternative(2)]}:makeResult(p.label);
  const r=await calculateConsensusTruckRoute({origin:{address:'test address'},destination:{lat:end[0],lng:end[1]},
   previewDiagnostics:true,previewAddressAudit:true},{calculator,geocoder,providers,policy:previewPolicy});
  const valid=issue==='clear';
  assert.equal(calls,1);
  assert.equal(r.crossCheck.status,valid?'aligned':'blocked');
  assert.equal(r.route.guidanceEligible,valid);
  assert.equal(hasIndependentlyVerifiedGuidance(r.route),valid);
  assert.equal(r.route.safetyRecord.decision,valid?'allowed':'blocked');
  assert.equal(r.route.safetyRecord.blockers.includes('truckAddressUnverified'),!valid);
  assert.equal(r.route.notices.some(n=>n.code==='providerRoutesAligned'),valid);
  assert.equal(r.crossCheck.addressHolds?.destination,undefined);
  assert.equal(r.previewDiagnostics.addresses.destination.status,'skipped');
  assert.doesNotMatch(JSON.stringify(r),/private message|test address/);
 }
});

test('all vetoed combinations are measured for diagnosis and excluded from agreement',async()=>{
 const calculator=async(_,{providers:[p]})=>p.id==='here'?
  {...blockedPrimary(),alternatives:[alternative(2)]}:makeResult(p.label,{guidanceEligible:false});
 const r=await calculateConsensusTruckRoute({previewDiagnostics:true},{calculator,providers,policy:previewPolicy});
 assert.equal(r.previewDiagnostics.approaches.length,2);
 for(const z of r.previewDiagnostics.approaches){
  assert.equal(z.veto,true);
  assert.equal(z.middle.p95Meters,0);
  assert.equal(z.origin.samples,42);
 }
 assert.deepEqual(r.crossCheck.persistentGaps,{pairs:0});
 assert.equal(r.route.guidanceEligible,false);
});

test('persistent gaps require complete evidence from every non-vetoed pair',async()=>{
 const {persistentGaps}=await import('../src/assets/routing/candidate-diagnostics.mjs');
 const zone={origin:{samples:42,maxMeters:800},destination:{samples:42,maxMeters:500},middle:{samples:80,p95Meters:5010}};
 const small={origin:{samples:41,maxMeters:900},middle:null};
 assert.deepEqual(persistentGaps([zone,small]),{pairs:2});
 assert.deepEqual(persistentGaps([zone,{...small,veto:true}]),{pairs:1,origin:800,middle:5010});
 assert.deepEqual(persistentGaps([{...zone,middle:{samples:80,p95Meters:5000}},zone]),{pairs:2,origin:800});
});

test('optional address check on the regular preview has no diagnostic payload or extra pin lookups',async()=>{
 let calls=0;
 const calculator=async(_,{providers:[p]})=>makeResult(p.label);
 const geocoder=async()=>{calls++;return {lat:end[0]+.006,lng:end[1],label:'private',resultType:'Point Address',confidence:1}};
 const body={origin:{lat:start[0],lng:start[1]},destination:{address:'sample destination'},previewAddressAudit:true};
 for(const [policy,enabled] of [[productionPolicy,true],[previewPolicy,false],[previewPolicy,true]]){
  const r=await calculateConsensusTruckRoute({...body,previewAddressAudit:enabled},{providers,calculator,policy,geocoder});
  const checked=policy===previewPolicy&&enabled;
  assert.equal(r.previewDiagnostics,undefined);
  assert.equal(!!r.crossCheck.addressAudit,checked);
  assert.equal(r.route.guidanceEligible,!checked);
  if(checked){
   assert.deepEqual(r.crossCheck.addressAudit.origin,{status:'skipped'});
   assert.ok(r.crossCheck.addressAudit.destination.meters>500);
   assert.equal(r.crossCheck.addressHolds.destination.status,'separated');
   assert.doesNotMatch(JSON.stringify(r.crossCheck.addressAudit),/private|destination label|Point Address|lng|lat/);
  }
 }
 assert.equal(calls,1);
 await assert.rejects(calculateConsensusTruckRoute(body,{providers:[providers[0]],calculator,policy:previewPolicy,geocoder}),/requires both providers/);
});

test('an audited failed comparison includes aggregate gaps without exposing alternatives',async()=>{
 const r=await calculateConsensusTruckRoute({origin:{address:'sample'},destination:{lat:end[0],lng:end[1]},previewAddressAudit:true},
 {providers,policy:previewPolicy,calculator:async(_,{providers:[p]})=>p.id==='here'?blockedPrimary():makeResult(p.label),
 geocoder:async()=>({lat:start[0],lng:start[1],resultType:'Point Address',confidence:.9})});
 assert.equal(r.previewDiagnostics,undefined);
 assert.equal(r.crossCheck.addressAudit.origin.meters,0);
 assert.deepEqual(r.crossCheck.persistentGaps,{pairs:0});
 assert.equal(r.route.safetyRecord.decision,'blocked');
});

test('ordinary preview reports recurring gaps without an extra geocoder or rejected paths',async()=>{
 let calls=0;
 const calculator=async(_,{providers:[p]})=>{
  calls++;
  return p.id==='here'?blockedPrimary():makeResult(p.label);
 };
 for(const policy of [previewPolicy,productionPolicy]){
  const r=await calculateConsensusTruckRoute({origin:{address:'A'},destination:{address:'B'}},
   {providers,policy,calculator,geocoder:async()=>assert.fail('unexpected address request')});
  assert.equal(r.previewDiagnostics,undefined);
  assert.equal(r.crossCheck.addressAudit,undefined);
  assert.deepEqual(r.crossCheck.persistentGaps,policy===previewPolicy?{pairs:0}:undefined);
  assert.equal(r.route.guidanceEligible,false);
 }
 assert.equal(calls,4);
});

test('common problems on excluded pairs are separate from eligible comparisons',async()=>{
 const {excludedPairGaps,persistentGaps}=await import('../src/assets/routing/candidate-diagnostics.mjs');
 const zone={veto:true,origin:{samples:42,maxMeters:1708},destination:{samples:42,maxMeters:7},
  middle:{samples:256,p95Meters:26426}};
 const other={...zone,middle:{samples:256,p95Meters:42000}};
 assert.deepEqual(excludedPairGaps([zone,other]),{pairs:2,origin:1708,middle:26426});
 assert.deepEqual(persistentGaps([zone,other]),{pairs:0});
 assert.equal(excludedPairGaps([zone,{...other,veto:false}]),undefined);
 assert.equal(excludedPairGaps([zone]),undefined);
 for(const origin of [{samples:41,maxMeters:995},{samples:42,maxMeters:500},{samples:42,maxMeters:Infinity},null])
  assert.equal(excludedPairGaps([zone,{...other,origin,middle:null}]),undefined);
});

test('preview reports shared approach splits even when all candidates are vetoed without extra calls',async()=>{
 for(const policy of [previewPolicy,productionPolicy]){
  let calls=0;
  const calculator=async(_,{providers:[p]})=>{
   calls++;
   if(p.id==='here')return {...blockedPrimary(),alternatives:[alternative(2,{guidanceEligible:false})]};
   return makeResult(p.label,{geometry:geometry.map(([a,b])=>[a,b+.02])});
  };
  const r=await calculateConsensusTruckRoute({},{providers,calculator,policy});
  assert.equal(calls,2);
  assert.equal(r.previewDiagnostics,undefined);
  assert.equal(r.route.guidanceEligible,false);
  assert.equal(r.route.safetyRecord.decision,'blocked');
  const reported=r.route.crossCheck.excludedPairGaps;
  if(policy===productionPolicy)assert.equal(reported,undefined);
  else{
   assert.equal(reported.pairs,2);
   assert.ok(reported.origin>500&&reported.destination>500);
   assert.deepEqual(Object.keys(reported).sort(),['destination','origin','pairs']);
   assert.deepEqual(r.crossCheck.persistentGaps,{pairs:0});
  }
 }
});

test('a later pass by the origin is not a pickup U-turn',async()=>{
 const {accessReview}=await import('../src/assets/routing/candidate-diagnostics.mjs');
 const empty={route:{steps:[],geometry:[]}};
 const trip=(geometry,geometryIndex)=>({route:{geometry,steps:[{action:'uturn',geometryIndex}],criticalNotices:[hereUTurn]}});
 const path=[[32,-96],[32.001,-96],[32.03,-96],[32.0002,-96],[32.05,-96]];
 assert.equal(accessReview(trip(path,3),empty),undefined);
 assert.equal(accessReview(empty,trip([...path].reverse(),1)),undefined);
 assert.equal(accessReview(trip(path,20),empty),undefined);
 assert.deepEqual(accessReview(trip(path,1),empty).uTurns,['origin']);
 assert.deepEqual(accessReview(empty,trip([...path].reverse(),3)).uTurns,['destination']);
});
