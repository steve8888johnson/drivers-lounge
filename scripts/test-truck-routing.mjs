import test from'node:test';import assert from'node:assert/strict';
import{decodeFlexiblePolyline,distanceMeters,normalizeHereRoute,normalizeTruckProfile,toHereVehicleParams,validateTruckProfile}from'../src/assets/routing/core.mjs';
import{normalizeTomTomRoute,toTomTomVehicleParams}from'../src/assets/routing/tomtom.mjs';
import{buildHereRouteURL,buildTomTomRouteURL,calculateTruckRoute,resolveTruckStop}from'../api/truck-route.mjs';
import{calculateConsensusTruckRoute}from'../api/truck-route-consensus.mjs';
import{readRoutingPolicy}from'../src/assets/routing/routing-policy.mjs';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function encUnsigned(value){let output='';do{let chunk=value&31;value=Math.floor(value/32);if(value)chunk|=32;output+=alphabet[chunk]}while(value);return output}
function encSigned(value){return encUnsigned(value<0?(-value*2-1):value*2)}
function encode(points,precision=5){let output=encUnsigned(1)+encUnsigned(precision),lastLat=0,lastLng=0;const factor=10**precision;for(const point of points){const lat=Math.round(point[0]*factor),lng=Math.round(point[1]*factor);output+=encSigned(lat-lastLat)+encSigned(lng-lastLng);lastLat=lat;lastLng=lng}return output}

const profile={heightFt:13,heightIn:6,widthFt:8,widthIn:6,overallLengthFt:72,trailerLengthFt:53,grossWeightLb:80000,currentWeightLb:78000,axleCount:5,trailerAxleCount:2,trailerCount:1,singleAxleGroupLb:12000,tandemAxleGroupLb:34000,tripleAxleGroupLb:0,hazmatCategories:[],routePreference:'fast'};
const points=[[32.7767,-96.797],[32.9,-96.7],[33.1,-96.5]];
const polyline=encode(points);
const herePayload={routes:[{id:'route-1',sections:[{polyline,travelSummary:{length:12345,duration:900,baseDuration:840},turnByTurnActions:[{action:'depart',instruction:'Head north',offset:0,length:500,duration:40},{action:'turn',instruction:'Turn right onto I-30',offset:1,length:11845,duration:860}],notices:[]}]}]};
const tomtomPayload={routes:[{summary:{lengthInMeters:12345,travelTimeInSeconds:900,trafficDelayInSeconds:60},legs:[{points:points.map(([latitude,longitude])=>({latitude,longitude}))}],sections:[{sectionType:'TRAVEL_MODE',startPointIndex:0,endPointIndex:2,travelMode:'truck'},{sectionType:'SPEED_LIMIT',startPointIndex:0,endPointIndex:1,maxSpeedLimitInKmh:105},{sectionType:'LANES',startPointIndex:1,endPointIndex:2,lanes:[{directions:['STRAIGHT'],follow:'STRAIGHT'}],laneSeparators:[]}],guidance:{instructions:[{routeOffsetInMeters:0,travelTimeInSeconds:0,point:{latitude:points[0][0],longitude:points[0][1]},pointIndex:0,instructionType:'DEPART',maneuver:'DEPART',message:'Leave Dallas'},{routeOffsetInMeters:500,travelTimeInSeconds:40,point:{latitude:points[1][0],longitude:points[1][1]},pointIndex:1,instructionType:'TURN',maneuver:'TURN_RIGHT',message:'Turn right onto I-30',street:'I-30'},{routeOffsetInMeters:12345,travelTimeInSeconds:900,point:{latitude:points[2][0],longitude:points[2][1]},pointIndex:2,instructionType:'ARRIVE',maneuver:'ARRIVE',message:'You have arrived'}]}}]};

test('truck profile normalizes and converts HERE provider units',()=>{const normalized=normalizeTruckProfile(profile);assert.equal(normalized.heightInches,162);assert.equal(normalized.widthInches,102);assert.equal(normalized.trailerCount,1);const validation=validateTruckProfile(normalized);assert.equal(validation.ready,true);const params=toHereVehicleParams(normalized);assert.equal(params['vehicle[height]'],'411');assert.equal(params['vehicle[width]'],'259');assert.equal(params['vehicle[axleCount]'],'5');assert.equal(params['vehicle[commercial]'],'true');assert.match(params['vehicle[weightPerAxleGroup]'],/^single:\d+,tandem:\d+$/)});

test('TomTom fallback profile converts dimensions, axle count and hazmat',()=>{const result=toTomTomVehicleParams({...profile,hazmatCategories:['flammable']});assert.equal(result.params.vehicleWeight,String(Math.round(78000*0.45359237)));assert.equal(result.params.vehicleNumberOfAxles,'5');assert.equal(result.params.vehicleCommercial,'true');assert.equal(result.params.vehicleLength,'21.95');assert.equal(result.params.vehicleWidth,'2.59');assert.equal(result.params.vehicleHeight,'4.11');assert.deepEqual(result.loadTypes,['USHazmatClass3']);assert.ok(Number(result.params.vehicleAxleWeight)>0);assert.ok(result.warnings.length>=2)});

test('permitted loads are blocked from automatic truck routing',()=>{const validation=validateTruckProfile({...profile,permittedLoad:true});assert.equal(validation.ready,false);assert.match(validation.errors.join(' '),/issued-permit workflow/i)});

test('a TomTom U-turn maneuver cannot independently clear a HERE route',()=>{
 const payload=structuredClone(tomtomPayload);
 payload.routes[0].guidance.instructions[1].maneuver='MAKE_UTURN';
 const route=normalizeTomTomRoute(payload,profile);
 assert.equal(route.guidanceEligible,false);
 assert.deepEqual(route.criticalNotices.map(item=>item.code),['violatedAvoidUTurns']);
});

test('standard routing fails closed above conservative legal-size and weight baselines',()=>{
 for(const unsafe of[
  {...profile,heightFt:14,heightIn:0},
  {...profile,widthFt:9,widthIn:0},
  {...profile,currentWeightLb:81000,grossWeightLb:90000},
  {...profile,singleAxleGroupLb:21000},
  {...profile,tandemAxleGroupLb:35000}
 ]){
  const validation=validateTruckProfile(unsafe);assert.equal(validation.ready,false);assert.match(validation.errors.join(' '),/issued-permit workflow/i);
 }
});

test('higher rated capacity can use standard routing when actual load and axle groups stay within baseline',()=>{const validation=validateTruckProfile({...profile,grossWeightLb:105500,currentWeightLb:78000});assert.equal(validation.ready,true);assert.match(validation.warnings.join(' '),/gross-weight capacity exceeds 80,000/i)});

test('flexible polyline round trips route points',()=>{const decoded=decodeFlexiblePolyline(polyline).points;assert.equal(decoded.length,points.length);for(let i=0;i<points.length;i++){assert.ok(Math.abs(decoded[i][0]-points[i][0])<0.00001);assert.ok(Math.abs(decoded[i][1]-points[i][1])<0.00001)}});

test('HERE response normalizes into guidance route',()=>{const route=normalizeHereRoute(herePayload,profile);assert.equal(route.provider,'HERE Routing API v8');assert.equal(route.routeClass,'commercial-restriction-aware');assert.equal(route.guidanceEligible,true);assert.equal(route.geometry.length,3);assert.equal(route.steps[1].instruction,'Turn right onto I-30');assert.equal(route.distanceMeters,12345)});

test('critical HERE provider notice blocks guidance',()=>{const payload=structuredClone(herePayload);payload.routes[0].sections[0].notices=[{code:'violatedVehicleRestriction',title:'Vehicle restriction violated',severity:'critical'}];const route=normalizeHereRoute(payload,profile);assert.equal(route.guidanceEligible,false);assert.equal(route.criticalNotices.length,1)});

test('a HERE U-turn action blocks guidance even if the provider omitted its notice',()=>{
 const payload=structuredClone(herePayload);
 payload.routes[0].sections[0].turnByTurnActions[1]={action:'uTurn',offset:1,length:11845,duration:860};
 const route=normalizeHereRoute(payload,profile);
 assert.equal(route.guidanceEligible,false);
 assert.deepEqual(route.criticalNotices.map(item=>item.code),['violatedAvoidUTurns']);
});

test('HERE alternatives share the stop audit and require no further provider requests',async()=>{
 const payload=structuredClone(herePayload);
 payload.routes[0].sections[0].notices=[{code:'violatedAvoidUTurns',severity:'critical'}];
 payload.routes.push({id:'malformed',sections:[{polyline:'bad'}]},{...structuredClone(herePayload.routes[0]),id:'clean-alternate'});
 let calls=0;
 const fetcher=async()=>{calls++;return new Response(JSON.stringify(payload));};
 const input={origin:{lat:points[0][0],lng:points[0][1]},destination:{lat:points[2][0],lng:points[2][1]},profile};
 const result=await calculateTruckRoute(input,{fetcher,apiKey:'test-key',includeHereAlternatives:true});
 assert.equal(calls,1);
 assert.equal(result.route.guidanceEligible,false);
 assert.deepEqual(result.alternatives.map(item=>item.rank),[3]);
 assert.equal(result.alternatives[0].result.route.providerRouteId,'clean-alternate');
 assert.equal(result.alternatives[0].result.stopAudit.status,'clear');
 assert.equal(result.alternatives[0].result.route.guidanceEligible,true);
 const primaryOnly=await calculateTruckRoute(input,{fetcher,apiKey:'test-key'});
 assert.equal('alternatives'in primaryOnly,false);
});

test('a HERE response-level violation also blocks its alternatives',()=>{
 const payload=structuredClone(herePayload);
 payload.routes.push(structuredClone(payload.routes[0]));
 payload.notices=[{code:'violatedTurnRestriction',severity:'critical'}];
 assert.equal(normalizeHereRoute(payload,profile,1).guidanceEligible,false);
});

test('provider adapters and production consensus select an audited alternative using only two route requests',async()=>{
 const length=Math.round(distanceMeters(points[0],points[1])+distanceMeters(points[1],points[2]));
 const [here,tomtom]=[structuredClone(herePayload),structuredClone(tomtomPayload)];
 const section=here.routes[0].sections[0];
 section.travelSummary={length,duration:2700};
 for(const action of section.turnByTurnActions)action.nextRoad={name:[{value:'I-30'}]};
 here.routes.push({...structuredClone(here.routes[0]),id:'aligned-alternative'});
 section.turnByTurnActions[1].action='uTurn';
 tomtom.routes[0].summary={lengthInMeters:length,travelTimeInSeconds:2700};
 const calls=[];
 const fetcher=async url=>{calls.push(url.hostname);return new Response(JSON.stringify(url.hostname==='router.hereapi.com'?here:tomtom));};
 const input={origin:{lat:points[0][0],lng:points[0][1]},destination:{lat:points[2][0],lng:points[2][1]},profile};
 const providers=[{id:'here',label:'HERE Routing API v8',key:'test-here-key'},{id:'tomtom',label:'TomTom Routing API v1',key:'test-tomtom-key'}];
 const calculator=(request,options)=>calculateTruckRoute(request,{...options,fetcher});
 const result=await calculateConsensusTruckRoute(input,{providers,calculator,policy:readRoutingPolicy({VERCEL_ENV:'production'})});
 assert.deepEqual(calls,['router.hereapi.com','api.tomtom.com']);
 assert.equal(result.route.providerRouteId,'aligned-alternative');
 assert.equal(result.crossCheck.selectedPrimaryRank,2);
 assert.equal(result.route.guidanceEligible,true);
 assert.equal(result.stopAudit.status,'clear');
 assert.equal(result.route.criticalNotices.length,0);
 assert.equal(JSON.stringify(result).includes('test-here-key'),false);
});

test('HERE legal-violation notice blocks guidance even when provider severity is informational',()=>{const payload=structuredClone(herePayload);payload.routes[0].sections[0].notices=[{code:'violatedAdminWideVehicleRestriction',title:'Violated admin-wide vehicle restriction.',severity:'info'}];const route=normalizeHereRoute(payload,profile);assert.equal(route.guidanceEligible,false);assert.equal(route.criticalNotices.length,1);assert.equal(route.criticalNotices[0].providerSeverity,'info');assert.equal(route.criticalNotices[0].blocking,true)});

test('TomTom response normalizes into guidance, lanes and speed limits',()=>{const route=normalizeTomTomRoute(tomtomPayload,profile);assert.equal(route.provider,'TomTom Routing API v1');assert.equal(route.routeClass,'commercial-restriction-aware-fallback');assert.equal(route.guidanceEligible,true);assert.equal(route.geometry.length,3);assert.equal(route.steps[1].instruction,'Turn right onto I-30');assert.equal(route.distanceMeters,12345);assert.equal(route.speedLimits[0].maxSpeedLimitInKmh,105);assert.equal(route.laneGuidance.length,1)});

test('HERE route request includes full commercial profile and safe baseline avoids',()=>{const url=buildHereRouteURL({origin:{lat:32.7,lng:-96.8},destination:{lat:29.7,lng:-95.3},profile},'server-secret');assert.equal(url.searchParams.get('transportMode'),'truck');assert.equal(url.searchParams.get('vehicle[height]'),'411');assert.equal(url.searchParams.get('vehicle[currentWeight]'),String(Math.round(78000*0.45359237)));assert.equal(url.searchParams.get('vehicle[commercial]'),'true');assert.equal(url.searchParams.get('avoid[features]'),'dirtRoad,uTurns');assert.equal(url.searchParams.get('apiKey'),'server-secret');assert.equal(url.searchParams.get('units'),'imperial')});

test('TomTom route request includes truck profile without weakening restrictions',()=>{const url=buildTomTomRouteURL({origin:{lat:32.7,lng:-96.8},destination:{lat:29.7,lng:-95.3},profile:{...profile,avoidTolls:true,hazmatCategories:['gas']}},'server-secret');assert.equal(url.searchParams.get('travelMode'),'truck');assert.equal(url.searchParams.get('vehicleNumberOfAxles'),'5');assert.equal(url.searchParams.get('vehicleCommercial'),'true');assert.deepEqual(url.searchParams.getAll('avoid'),['unpavedRoads','carpools','tollRoads']);assert.deepEqual(url.searchParams.getAll('sectionType'),['lanes','speedLimit','traffic','travelMode','carpool']);assert.deepEqual(url.searchParams.getAll('vehicleLoadType'),['USHazmatClass2']);assert.equal(url.searchParams.get('key'),'server-secret')});

test('HERE server adapter geocodes, routes and returns only normalized data',async()=>{let calls=0;const fetcher=async url=>{calls++;const href=String(url);if(href.includes('geocode.search.hereapi.com')){const isDallas=href.includes('Dallas');return new Response(JSON.stringify({items:[{title:isDallas?'Dallas, TX':'Houston, TX',resultType:'locality',position:isDallas?{lat:32.7767,lng:-96.797}:{lat:29.7604,lng:-95.3698},scoring:{queryScore:.99}}]}),{status:200,headers:{'content-type':'application/json'}})}return new Response(JSON.stringify(herePayload),{status:200,headers:{'content-type':'application/json'}})};const result=await calculateTruckRoute({origin:{address:'Dallas, TX'},destination:{address:'Houston, TX'},profile},{fetcher,apiKey:'test-key'});assert.equal(calls,3);assert.equal(result.origin.label,'Dallas, TX');assert.equal(result.destination.label,'Houston, TX');assert.equal(result.route.providerRouteId,'route-1');assert.equal(JSON.stringify(result).includes('test-key'),false)});

test('TomTom fallback adapter geocodes, routes and exposes limitations',async()=>{let calls=0;const fetcher=async url=>{calls++;const href=String(url);if(href.includes('/search/2/geocode/')){const isDallas=decodeURIComponent(href).includes('Dallas');return new Response(JSON.stringify({results:[{type:'Geography',id:isDallas?'dallas':'houston',matchConfidence:{score:.99},address:{freeformAddress:isDallas?'Dallas, TX':'Houston, TX'},position:isDallas?{lat:32.7767,lon:-96.797}:{lat:29.7604,lon:-95.3698}}]}),{status:200,headers:{'content-type':'application/json'}})}return new Response(JSON.stringify(tomtomPayload),{status:200,headers:{'content-type':'application/json'}})};const result=await calculateTruckRoute({origin:{address:'Dallas, TX'},destination:{address:'Houston, TX'},profile},{fetcher,apiKey:'test-key',provider:'tomtom'});assert.equal(calls,3);assert.equal(result.route.provider,'TomTom Routing API v1');assert.equal(result.origin.label,'Dallas, TX');assert.ok(result.profileWarnings.some(value=>/fallback receives/i.test(value)));assert.equal(JSON.stringify(result).includes('test-key'),false)});

test('server adapter fails closed without provider credentials',async()=>{await assert.rejects(()=>calculateTruckRoute({origin:{address:'Dallas'},destination:{address:'Houston'},profile},{apiKey:''}),/not configured/i)});

test('missing or invalid coordinate input is rejected before provider lookup',async()=>{
 let calls=0;const fetcher=async()=>{calls++;throw Error('Unexpected provider lookup')};
 for(const stop of[{lat:null,lng:null},{lat:'',lng:''},{lat:' ',lng:' '},{lat:false,lng:true},{lat:91,lng:0},{lat:0,lng:181},{lat:32.7},{lng:-96.8}]){
  await assert.rejects(()=>resolveTruckStop(stop,{id:'tomtom',key:'test'},fetcher),/valid latitude and longitude/i);
 }
 assert.equal(calls,0);
});
test('valid zero coordinates remain usable',async()=>{
 const stop=await resolveTruckStop({lat:0,lng:0},null);
 assert.equal(stop.lat,0);assert.equal(stop.lng,0);
});
test('TomTom instructions without pointIndex resolve to their coordinate',()=>{
 const payload=structuredClone(tomtomPayload);
 for(const step of payload.routes[0].guidance.instructions)delete step.pointIndex;
 const route=normalizeTomTomRoute(payload,profile);
 assert.deepEqual(route.steps.map(step=>step.geometryIndex),[0,1,2]);
});
test('invalid TomTom pointIndex does not move later maneuvers to route start',()=>{
 for(const value of[null,'',false,-1,0.4,999]){
  const payload=structuredClone(tomtomPayload);
  payload.routes[0].guidance.instructions[1].pointIndex=value;
  const route=normalizeTomTomRoute(payload,profile);
  assert.equal(route.steps[1].geometryIndex,1);
 }
});

test('TomTom alternatives use their own maneuvers and reject missing geometry',()=>{
 const unsafe=structuredClone(tomtomPayload.routes[0]);
 unsafe.guidance.instructions[0].maneuver='MAKE_UTURN';
 const payload={routes:[tomtomPayload.routes[0],unsafe,{}]};
 assert.equal(normalizeTomTomRoute(payload,profile).guidanceEligible,true);
 assert.equal(normalizeTomTomRoute(payload,profile,1).guidanceEligible,false);
 assert.throws(()=>normalizeTomTomRoute(payload,profile,2));
});

test('HERE shared boundaries preserve section-local notice spans and maneuver offsets',()=>{
 const payload=structuredClone(herePayload),next=structuredClone(payload.routes[0].sections[0]);
 next.polyline=encode([points.at(-1),[33.2,-96],[33.3,-95]]);
 next.notices=[{code:'violatedVehicleRestriction',severity:'critical'}];
 next.spans=[{offset:-1,notices:[0]},{offset:0,notices:[4]},{offset:1,notices:[0]}];
 payload.routes[0].sections.push(next);
 const result=normalizeHereRoute(payload,profile);
 assert.equal(result.geometry.length,5);
 assert.deepEqual(result.steps.map(s=>s.geometryIndex),[0,1,2,3]);
 assert.equal(result.criticalNotices[0].geometryIndex,3);
 assert.equal(result.guidanceEligible,false);
 assert.ok(buildHereRouteURL({origin:{},destination:{},profile},'fixture').searchParams.get('spans').split(',').includes('notices'));
});

test('only server options widen the provider search and the response size stays bounded',async()=>{
 const input={origin:{lat:points[0][0],lng:points[0][1]},destination:{lat:points[2][0],lng:points[2][1]},profile,expanded:true};
 for(const [provider,fixture,param,maximum] of [['here',herePayload,'alternatives',6],['tomtom',tomtomPayload,'maxAlternatives',5]]){
  for(const expanded of [false,true]){
   const limit=expanded?maximum:2;
   let calls=0;
   const fetcher=async url=>{
    calls++;
    assert.equal(new URL(url).searchParams.get(param),String(limit));
    return Response.json({routes:Array(10).fill(fixture.routes[0])});
   };
   const result=await calculateTruckRoute(input,{fetcher,apiKey:'test-key',provider,includeHereAlternatives:true,includeTomTomAlternatives:true,expanded});
   assert.equal(calls,1);
   assert.equal(result.alternatives.length,limit);
   assert.equal(result.alternatives.at(-1).rank,limit+1);
   assert.ok(result.alternatives.every(a=>a.result.stopAudit.status==='clear'));
  }
 }
});

test('TomTom requires contiguous truck mode coverage for every alternative',()=>{
 const segment=(startPointIndex,endPointIndex,travelMode='truck')=>({sectionType:'TRAVEL_MODE',startPointIndex,endPointIndex,travelMode});
 const check=(sections,mode='truck')=>{
  const payload=structuredClone(tomtomPayload);
  payload.report={effectiveSettings:[{key:'travelMode',value:mode},{key:'irrelevant',value:'private test value'}]};
  payload.routes.push({...structuredClone(payload.routes[0]),sections});
  return normalizeTomTomRoute(payload,profile,1);
 };
 const good=check([segment(1,2),segment(0,1)]);
 assert.equal(good.truckCoverage.confirmed,true);
 assert.equal(good.truckCoverage.sections,2);
 assert.equal(good.guidanceEligible,true);
 assert.equal(JSON.stringify(good).includes('private test value'),false);
 for(const sections of [[],[segment(0,1)],[segment(1,2)],[segment(0,3)],[segment(0,0),segment(0,2)],[segment(0,2),segment(1,2)],[segment(null,2)],[segment(0,1.5)]]){
  const result=check(sections);
  assert.equal(result.guidanceEligible,false);
  assert.ok(result.criticalNotices.some(n=>n.code==='truckModeUnconfirmed'));
 }
 for(const mode of ['car','other','',null]){
  const result=check([segment(0,1),segment(1,2,mode)]);
  assert.equal(result.guidanceEligible,false);
  assert.equal(result.truckCoverage.nonTruck,1);
  assert.ok(result.criticalNotices.some(n=>n.code==='nonTruckSection'));
 }
 assert.equal(check([segment(0,2)],'car').truckCoverage.confirmed,false);
 const hov=check([segment(0,2),{sectionType:'CARPOOL',startPointIndex:0,endPointIndex:1}]);
 assert.equal(hov.guidanceEligible,false);
 assert.equal(hov.truckCoverage.carpool,1);
 assert.ok(hov.criticalNotices.some(n=>n.code==='carpoolEligibilityUnverified'));
});

test('missing truck mode is localized along the path without exposing alternative coordinates',()=>{
 const evaluate=(from,to)=>{
  const payload=structuredClone(tomtomPayload),route=payload.routes[0];
  // The fourth point loops close to the start. The corresponding road is
  // several kilometres into the trip and must retain the corridor label.
  route.legs[0].points=[0,.001,.03,.001,.06,.099,.10].map(lon=>({latitude:40,longitude:-80+lon}));
  route.sections=[[0,from,'truck'],[from,to,'other'],[to,6,'truck']].filter(([a,b])=>b>a)
   .map(([startPointIndex,endPointIndex,travelMode])=>({sectionType:'TRAVEL_MODE',startPointIndex,endPointIndex,travelMode}));
  const out=normalizeTomTomRoute(payload,profile);
  assert.equal(out.guidanceEligible,false);
  assert.doesNotMatch(JSON.stringify(out.truckCoverage),/latitude|longitude|pointIndex|geometry/i);
  return out.truckCoverage;
 };
 const start=evaluate(0,1),finish=evaluate(5,6);
 assert.deepEqual(start.zones,['origin']);
 assert.deepEqual(finish.zones,['destination']);
 assert.deepEqual(evaluate(2,3).zones,['middle']);
 assert.deepEqual(evaluate(0,6).zones,['origin','middle','destination']);
 assert.ok(start.gaps[0].lengthMeters>80&&start.gaps[0].lengthMeters<90);
 assert.equal(start.gaps[0].touchesStart,true);
 assert.equal(finish.gaps[0].touchesEnd,true);
 assert.equal(finish.gaps[0].fromEndMeters,0);
});
