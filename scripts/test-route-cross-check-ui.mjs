import test from'node:test';
import assert from'node:assert/strict';
import{crossCheckPresentation,lockedPairSummary}from'../src/assets/routing/route-cross-check-ui.mjs';
import{dispatchRouteResponse}from'../src/assets/routing/route-stop-adapter.mjs';

test('single-provider routes are labeled unverified without inventing confidence',()=>{
 const view=crossCheckPresentation({status:'single-provider',providers:['TomTom Routing API v1']});
 assert.equal(view.tone,'warning');
 assert.equal(view.badge,'Not independently verified');
 assert.match(view.title,/single-provider/i);
 assert.match(view.body,/TomTom Routing API v1/);
});

test('aligned dual-provider routes show measured comparison details',()=>{
 const view=crossCheckPresentation({status:'aligned',providers:['HERE Routing API v8','TomTom Routing API v1'],metrics:{distanceDeltaPct:3.24,p95SeparationMeters:820,roadNameOverlapPct:76.66}});
 assert.equal(view.tone,'good');assert.equal(view.badge,'Cross-checked');
 assert.match(view.body,/distance difference 3.2%/);
 assert.match(view.body,/820 m/);
 assert.match(view.body,/76.7%/);
});

test('review and blocked results visibly lock guidance',()=>{
 for(const status of['review','blocked']){
  const view=crossCheckPresentation({status,reasons:['Provider route disagreement.']});
  assert.equal(view.tone,'bad');assert.equal(view.badge,'Guidance locked');assert.match(view.body,/disagreement/i);
 }
});

test('route response event publishes normalized payload without exposing fetch internals',()=>{
 const events=[];
 class FakeCustomEvent{constructor(type,options){this.type=type;this.detail=options.detail;}}
 const root={defaultView:{CustomEvent:FakeCustomEvent},dispatchEvent:event=>{events.push(event);return true;}};
 const payload={crossCheck:{status:'aligned'}};
 assert.equal(dispatchRouteResponse(root,payload),true);
 assert.equal(events.length,1);assert.equal(events[0].type,'routing-route-response');assert.equal(events[0].detail,payload);
 assert.equal(dispatchRouteResponse(null,payload),false);
});

test('parked review reports measured differences without filling missing values with zero',()=>{
 const view=crossCheckPresentation({status:'review',metrics:{distanceDeltaPct:28.5,roadNameOverlapPct:15.2}});
 assert.match(view.bodyExtra,/28.5%/);
 assert.match(view.bodyExtra,/15.2%/);
 assert.equal(crossCheckPresentation({status:'blocked'}).bodyExtra,'');
});

test('locked review distinguishes first-pair measures from the total comparisons',()=>{
 const view=crossCheckPresentation({status:'blocked',metrics:{durationDeltaPct:37.7,maxSeparationMeters:700},pairEvidence:[{status:'blocked'},{status:'ineligible'},{status:'review'}]});
 assert.match(view.bodyExtra,/37.7%/);
 assert.match(view.bodyExtra,/700 m/);
 assert.match(view.bodyExtra,/None of 3 route pairs passed/);
 assert.equal(view.badge,'Guidance locked');
});

test('parked review separates a route veto, conflicting paths, travel and road names without double counting',()=>{
 const pairEvidence=[
  {status:'blocked',primaryCodes:['violatedAvoidUTurns'],flags:['time','roadNames']},
  {status:'ineligible'},
  {status:'blocked',flags:['geometry','distance','roadNames']},
  {status:'review',flags:['time','roadNames']},
  {status:'review',flags:['roadNames']}
 ];
 assert.deepEqual(lockedPairSummary(pairEvidence),{excluded:2,path:1,travel:1,names:1,other:0});
 const display=rows=>crossCheckPresentation({status:'blocked',pairEvidence:rows}).bodyExtra;
 assert.match(display(pairEvidence),/1 pair failed only the road-name check/);
 assert.match(display(pairEvidence.slice(0,2)),/Every pair includes a restricted or ineligible route/);
 assert.match(display(pairEvidence.slice(0,3)),/disagrees on the path/);
 assert.match(display(pairEvidence.slice(0,4)),/travel times or distances disagree/);
 assert.equal(lockedPairSummary([...pairEvidence,{status:'aligned'}]),null);
 assert.equal(lockedPairSummary([null]),null);
 assert.equal(lockedPairSummary([]),null);
 assert.doesNotMatch(display([{status:'blocked',flags:['roadNames']},{status:'ineligible'}]),/only the road-name/);
});

test('show complete approach samples only on locked comparisons without exposing coordinates or implying access',()=>{
 const approachGaps={origin:{samples:42,maxMeters:7},destination:{samples:42,maxMeters:735}};
 const show=()=>crossCheckPresentation({status:'review',approachGaps});
 assert.match(show().bodyExtra,/departure 7 m/);
 assert.match(show().bodyExtra,/arrival 735 m/);
 assert.equal(show().badge,'Guidance locked');
 assert.equal(crossCheckPresentation({status:'aligned',approachGaps}).bodyExtra,undefined);
 approachGaps.origin.samples=17;
 approachGaps.destination.maxMeters=NaN;
 assert.equal(show().bodyExtra,'');
});

test('local disagreement is not labeled as a name-only match',()=>{
 const result=crossCheckPresentation({status:'review',flags:['approach','roadNames'],approachGaps:{origin:{samples:42,maxMeters:1032},destination:{samples:42,maxMeters:6}},pairEvidence:[{status:'review',flags:['approach','roadNames']},{status:'ineligible'}]});
 assert.match(result.bodyExtra,/Confirm the origin truck entrance/);
 assert.doesNotMatch(result.bodyExtra,/only the road-name/);
});

test('parked review flags address holds separately from persistent approach splits',()=>{
 const x=crossCheckPresentation({status:'blocked',addressHolds:{destination:{status:'separated',meters:2037}},
  persistentGaps:{pairs:5,destination:890,middle:8600}});
 assert.match(x.bodyExtra,/destination address check differs/);
 assert.match(x.bodyExtra,/All 5 pairs.*destination approach and middle corridor/);
 assert.equal(x.badge,'Guidance locked');
 const y=crossCheckPresentation({status:'blocked',addressHolds:{origin:{status:'unavailable'}},persistentGaps:{pairs:0}});
 assert.match(y.bodyExtra,/origin address check inconclusive/);
 assert.doesNotMatch(y.bodyExtra,/All 0|0 m/);
});

test('a middle corridor conflict is not counted as a spelling discrepancy',()=>{
 const pairEvidence=[{status:'review',flags:['roadNames','corridor'],metrics:{middle:{p95Meters:1510,within150Pct:18.4}}},{status:'ineligible'}];
 const view=crossCheckPresentation({status:'blocked',pairEvidence});
 assert.match(view.bodyExtra,/18.4%/);
 assert.doesNotMatch(view.bodyExtra,/only the road-name/);
 assert.equal(lockedPairSummary(pairEvidence).path,1);
 const positive=crossCheckPresentation({status:'aligned',addressAudit:{origin:{status:'skipped'},destination:{status:'compared',meters:98}}});
 assert.match(positive.bodyExtra,/origin pin kept as selected/);
 assert.match(positive.bodyExtra,/destination lookups differ by 98 m/);
});

test('dispatch request uses only the displayed stops and separates law, gate and corridor issues',async()=>{
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 const payload={origin:{label:'Terminal\nA'},destination:{label:'Delivery'},route:{profile:{grossWeightLb:80000,trailerLengthFt:53},
  criticalNotices:[{code:'nycTrailerAccessUnverified',stopRoles:['destination'],title:'secret message'}]}};
 const check={status:'blocked',pairEvidence:[{primaryCodes:[]},{primaryCodes:['whiteHouseAccessUnverified']}],
  persistentGaps:{pairs:5,middle:20000},addressHolds:{destination:{meters:1888}}};
 const text=dispatchRequest(check,payload);
 assert.match(text,/Terminal A → Delivery/);
 assert.match(text,/53 ft trailer, 80,000 lb/);
 assert.match(text,/NYC DOT for destination/);
 assert.match(text,/destination truck gate pin/);
 assert.match(text,/permitted truck corridor/);
 assert.doesNotMatch(text,/White House|secret|origin truck gate/);
 assert.equal(dispatchRequest({...check,status:'aligned'},payload),'');
 assert.equal(dispatchRequest({...check,secondaryError:'offline'},payload),'');
 const turns=dispatchRequest({status:'review',accessReview:{uTurns:['origin','destination']}});
 assert.equal(turns.match(/avoiding U-turns/g).length,2);
 assert.match(dispatchRequest(check,{route:{profile:{hazmatCategories:['flammable']}}}),/tunnel restrictions/);
});

test('a non-truck section keeps named restrictions and identifies the correct gate for dispatch',async()=>{
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 const {reviewPresentation,modeGapSummary}=await import('../src/assets/routing/ui-core.mjs');
 const truckCoverage={complete:true,confirmed:false,nonTruck:1,zones:['destination']};
 const crossCheck={status:'blocked',secondary:{truckCoverage,criticalNoticeCodes:['nonTruckSection','pulaskiTruckRestriction']}};
 const view=reviewPresentation({crossCheck});
 assert.equal(view.showSteps,false);
 assert.match(view.message,/Pulaski Skyway.*near delivery/);
 assert.match(dispatchRequest(crossCheck),/near delivery.*\n.*Pulaski.*\n.*destination truck gate/);
 assert.doesNotMatch(dispatchRequest(crossCheck),/origin truck gate/);
 assert.equal(modeGapSummary({...truckCoverage,complete:false}),'');
 assert.equal(modeGapSummary({...truckCoverage,zones:['private input']}),'');
 assert.match(modeGapSummary({...truckCoverage,zones:['origin','destination']}),/near pickup and near delivery/);
});

test('terminal roads at ORD and Logan prompt a receiving check only on the affected end',async()=>{
 const {accessReview}=await import('../src/assets/routing/candidate-diagnostics.mjs');
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 const empty={route:{geometry:[],steps:[]}};
 for(const [point,names] of [[[41.9755,-87.8859],['Departures','Terminal 5']],[[42.3651,-71.0219],['Terminal A Departures','Terminal A']]]){
  const near=[point[0]+.001,point[1]],away=[40.6,-92];
  const candidate=(geometry,road,geometryIndex,signOnly=false)=>({route:{geometry,steps:[{road,geometryIndex,signOnly}]}});
  for(const name of names){
   const trip=candidate([away,near,point],name,1);
   const hint=accessReview(trip,trip);
   assert.deepEqual(hint.passengerTerminals,['destination']);
   const check={status:'blocked',accessReview:hint};
   const card=crossCheckPresentation(check);
   assert.equal(card.badge,'Guidance locked');
   assert.match(card.bodyExtra,/passenger terminal roads appeared near delivery/);
   const message=dispatchRequest(check);
   assert.match(message,/receiving building, truck gate and handler/);
   assert.match(message,/destination truck gate/);
   assert.doesNotMatch(message,/origin truck gate|\d+\.\d+/);
   assert.deepEqual(accessReview(empty,candidate([near,point,away],name,1)).passengerTerminals,['origin']);
   assert.equal(accessReview(empty,candidate([point,near],name,1,true)),undefined);
   assert.equal(accessReview(empty,candidate([away,point,away],name,1)),undefined);
   assert.equal(accessReview(empty,candidate([away,point,away,near],name,1)),undefined);
   assert.equal(accessReview(empty,candidate([away,away],name,1)),undefined);
  }
  for(const road of ['Cargo Terminal A','Terminal Access Rd','Exit for Departures','Terminal B Cargo','Terminal 5 Freight'])assert.equal(accessReview(empty,candidate([near,point],road,0)),undefined);
 }
 const stale={status:'aligned',accessReview:{passengerTerminals:['destination']}};
 assert.equal(dispatchRequest(stale),'');
 assert.doesNotMatch(crossCheckPresentation(stale).bodyExtra||'',/terminal/);
 assert.doesNotMatch(dispatchRequest({status:'blocked',accessReview:{passengerTerminals:['untrusted']}}),/untrusted|terminal/);
});

test('dispatch separates excluded paths, truck mode coverage and the permitted corridor',async()=>{
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 const check={status:'blocked',persistentGaps:{pairs:0},excludedPairGaps:{pairs:2,origin:1708,middle:26426},
  pairEvidence:[{status:'blocked',flags:['secondaryBlocked']},{status:'ineligible'}]};
 assert.match(crossCheckPresentation(check).bodyExtra,/All 2 excluded pairs.*1,708 m near pickup.*26,426 m/);
 assert.match(dispatchRequest(check),/origin truck gate.*\n.*highway and interchanges/);
 assert.doesNotMatch(dispatchRequest(check),/destination truck gate/);
 for(const invalid of [{persistentGaps:{pairs:1}},{pairEvidence:[{status:'review'},{status:'ineligible'}]},{pairEvidence:[]},{status:'aligned'}]){
  assert.doesNotMatch(dispatchRequest({...check,...invalid}),/excluded pairs/);
 }
});

test('mode gap lengths require complete endpoint evidence and only use the displayed route',async()=>{
 const {modeGapSummary}=await import('../src/assets/routing/ui-core.mjs');
 const start={touchesStart:true,touchesEnd:false,fromStartMeters:0,fromEndMeters:42437,lengthMeters:981};
 const end={touchesStart:false,touchesEnd:true,fromStartMeters:43023,fromEndMeters:0,lengthMeters:396};
 const coverage={complete:true,confirmed:false,nonTruck:2,zones:['origin','destination'],gaps:[end,start]};
 assert.match(modeGapSummary(coverage),/first 981 m and last 396 m/);
 for(const bad of [[],[end,end],[end],[start,{...end,lengthMeters:-1}],[end,{...start,touchesStart:false}],
  [end,{...start,fromStartMeters:9}],[start,{...end,lengthMeters:'private'}]]){
  const text=modeGapSummary({...coverage,gaps:bad});
  assert.match(text,/near pickup and near delivery/);
  assert.doesNotMatch(text,/first|last|private/);
 }
});

test('Washington receiving instructions follow the actual stop role',async()=>{
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 for(const [stopRoles,purpose] of [[['origin'],'pickup'],[['destination'],'delivery'],[[],'stop']]){
  const profile={overallLengthFt:72,axleCount:5};
  const text=dispatchRequest({status:'blocked'},{route:{profile,criticalNotices:[{code:'whiteHouseAccessUnverified',stopRoles}]}});
  assert.ok(text.includes('authorized '+purpose+' location'));
  assert.match(text,/72 ft overall, 5 axles/);
 }
});

test('a locked dispatch message with coordinate labels does not expose either pin',async()=>{
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 for(const label of ['40.719600,-73.915100','+40.7196, -73.9151','40, -73','GPS 40.7196, -73.9151']){
  for(const side of ['origin','destination']){
   const text=dispatchRequest({status:'blocked'},{origin:{label:'Office'},destination:{label:'Yard'},[side]:{label}});
   assert.doesNotMatch(text,/Requested stops|40|73/);
   assert.match(text,/Truck guidance locked/);
  }
 }
});

test('dock questions use only the current verified notice role and never insert an alternative address',async()=>{
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 const route={notices:[{code:'houstonDockUnverified',stopRoles:['destination']},{code:'dallasDockReview',stopRoles:['origin']}]};
 const text=dispatchRequest({status:'blocked'},{route});
 assert.match(text,/Pickup — Verify whether the Dallas event/);
 assert.match(text,/Delivery — Confirm the assigned Houston freight dock/);
 assert.doesNotMatch(text,/1225|Savannah|GWCC/);
 assert.equal(dispatchRequest({status:'aligned'},{route}),'');
});
