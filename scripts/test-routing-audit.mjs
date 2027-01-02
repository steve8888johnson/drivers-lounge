import test from'node:test';
import assert from'node:assert/strict';
import{calculateTruckRoute}from'../api/truck-route.mjs';
import{applyCommercialRouteAudit,auditCommercialRoute}from'../src/assets/routing/restrictions.mjs';

const profile={heightFt:13,heightIn:6,heightInches:162,widthFt:8,widthIn:6,widthInches:102,overallLengthFt:72,trailerLengthFt:53,grossWeightLb:80000,currentWeightLb:78000,axleCount:5,trailerAxleCount:2,trailerCount:1,singleAxleGroupLb:12000,tandemAxleGroupLb:34000,tripleAxleGroupLb:0,hazmatCategories:[],routePreference:'fast'};
const baseRoute=(geometry,steps,distanceMeters=10000)=>({schema:'dl-commercial-route/v1',provider:'Test provider',routeClass:'commercial-restriction-aware',calculatedAt:new Date().toISOString(),profile,distanceMeters,durationSeconds:900,baseDurationSeconds:850,geometry,steps,notices:[],criticalNotices:[],guidanceEligible:true});

const texasTomTomPayload={routes:[{summary:{lengthInMeters:385000,travelTimeInSeconds:13400,trafficDelayInSeconds:300},legs:[{points:[{latitude:32.7767,longitude:-96.797},{latitude:31.5,longitude:-96.1},{latitude:29.7604,longitude:-95.3698}]}],sections:[{sectionType:'TRAVEL_MODE',startPointIndex:0,endPointIndex:2,travelMode:'truck'},{sectionType:'SPEED_LIMIT',startPointIndex:0,endPointIndex:2,maxSpeedLimitInKmh:105}],guidance:{instructions:[{routeOffsetInMeters:0,travelTimeInSeconds:0,point:{latitude:32.7767,longitude:-96.797},pointIndex:0,maneuver:'DEPART',message:'Leave Dallas',street:'I-45'},{routeOffsetInMeters:385000,travelTimeInSeconds:13400,point:{latitude:29.7604,longitude:-95.3698},pointIndex:2,maneuver:'ARRIVE',message:'Arrive Houston',street:'I-45'}]}}]};

test('independent audit blocks a New York City commercial parkway',()=>{
 const route=baseRoute([[40.82,-73.91],[40.66,-73.85]],[{road:'Belt Parkway',instruction:'Continue',lengthMeters:10000,geometryIndex:0}]);
 const audit=auditCommercialRoute(route,profile);
 assert.equal(audit.regions.newYorkCity,true);
 assert.equal(audit.status,'blocked');
 assert.equal(audit.criticalNotices[0].code,'officialCommercialRoadProhibition');
 const applied=applyCommercialRouteAudit(route,profile);
 assert.equal(applied.guidanceEligible,false);
});

test('independent audit does not mistake a sign toward Storrow Drive for travel on Storrow Drive',()=>{
 const route=baseRoute([[42.37,-71.05],[42.36,-71.09]],[{road:'Charles River Dam Road',instruction:'Keep left toward Storrow Drive',lengthMeters:10000,geometryIndex:0}]);
 const audit=auditCommercialRoute(route,{...profile,trailerCount:0,axleCount:3});
 assert.equal(audit.regions.boston,true);
 assert.equal(audit.criticalNotices.length,0);
 assert.equal(audit.status,'clear');
});

test('independent audit blocks actual Boston river-road travel',()=>{
 const route=baseRoute([[42.37,-71.05],[42.35,-71.12]],[{road:'Storrow Drive',instruction:'Continue west',lengthMeters:10000,geometryIndex:0}]);
 const audit=auditCommercialRoute(route,{...profile,trailerCount:0,axleCount:3});
 assert.equal(audit.status,'blocked');
 assert.equal(audit.criticalNotices[0].code,'officialLowClearanceTruckProhibition');
});

test('independent audit blocks I-895 tunnel corridor for an 8 foot 6 inch truck',()=>{
 const route=baseRoute([[39.31,-76.69],[39.23,-76.55]],[{road:'I-895 / Baltimore Harbor Tunnel Thruway',instruction:'Continue',lengthMeters:10000,geometryIndex:0}]);
 const audit=auditCommercialRoute(route,profile);
 assert.equal(audit.regions.baltimore,true);
 assert.ok(audit.criticalNotices.some(item=>item.code==='officialBaltimoreTunnelVehicleRestriction'));
});

test('independent audit fails closed when named-road coverage is too low in a high-risk region',()=>{
 const route=baseRoute([[40.82,-73.91],[40.66,-73.85]],[{road:'I-278',instruction:'Continue',lengthMeters:1000,geometryIndex:0}],10000);
 const audit=auditCommercialRoute(route,profile);
 assert.equal(audit.status,'blocked');
 assert.ok(audit.criticalNotices.some(item=>item.code==='independentAuditCoverageInsufficient'));
});

test('retryable primary outage uses the configured commercial fallback',async()=>{
 let calls=0;
 const fetcher=async url=>{
  calls++;
  if(String(url).includes('router.hereapi.com'))return new Response(JSON.stringify({title:'Temporary provider outage'}),{status:503,headers:{'content-type':'application/json'}});
  return new Response(JSON.stringify(texasTomTomPayload),{status:200,headers:{'content-type':'application/json'}});
 };
 const result=await calculateTruckRoute({origin:{lat:32.7767,lng:-96.797,label:'Dallas'},destination:{lat:29.7604,lng:-95.3698,label:'Houston'},profile},{fetcher,providers:[{id:'here',key:'here-test'},{id:'tomtom',key:'tomtom-test'}]});
 assert.equal(calls,2);
 assert.equal(result.route.provider,'TomTom Routing API v1');
 assert.equal(result.route.providerFallback.used,true);
 assert.match(result.profileWarnings[0],/HERE Routing API v8 was unavailable/i);
 assert.equal(JSON.stringify(result).includes('here-test'),false);
 assert.equal(JSON.stringify(result).includes('tomtom-test'),false);
});

test('non-retryable provider rejection does not switch engines and invent a route',async()=>{
 let calls=0;
 const fetcher=async()=>{calls++;return new Response(JSON.stringify({title:'Vehicle profile cannot be routed'}),{status:400,headers:{'content-type':'application/json'}});};
 await assert.rejects(()=>calculateTruckRoute({origin:{lat:32.7767,lng:-96.797,label:'Dallas'},destination:{lat:29.7604,lng:-95.3698,label:'Houston'},profile},{fetcher,providers:[{id:'here',key:'here-test'},{id:'tomtom',key:'tomtom-test'}]}),/cannot be routed/i);
 assert.equal(calls,1);
});

test('abbreviated parkways from the Newark preview are blocked without treating an expressway as a parkway',()=>{
 const geometry=[[40.828,-73.8389],[40.8217,-73.8364]];
 for(const road of ['Hutchinson River Pkwy','Grand Central Pkwy','Belt Pkwy. W','F.D.R. Dr']){
  const result=applyCommercialRouteAudit(baseRoute(geometry,[{road,lengthMeters:10000,geometryIndex:0}]),profile);
  assert.equal(result.guidanceEligible,false,road);
  const [notice]=result.criticalNotices;
  assert.equal(notice.code,'officialCommercialRoadProhibition');
  assert.equal(notice.road,road);
  assert.equal(notice.geometryIndex,0);
 }
 for(const road of ['Hutchinson River Expy','I-678','Grand Central Terminal']){
  const result=applyCommercialRouteAudit(baseRoute(geometry,[{road,instruction:'Toward Grand Central Pkwy',lengthMeters:10000}]),profile);
  assert.equal(result.criticalNotices.length,0,road);
 }
});
test('tunnel abbreviations and numbered tunnel labels trigger existing Baltimore checks',()=>{
 for(const road of ['Fort McHenry Tunl','Baltimore Harbor Tunl','Interstate Highway 895 N','I895']){
  const candidate=baseRoute([[39.31,-76.69],[39.23,-76.55]],[{road,lengthMeters:10000}]);
  const result=applyCommercialRouteAudit(candidate,{...profile,hazmatCategories:['flammable']});
  assert.equal(result.guidanceEligible,false,road);
  assert.ok(result.criticalNotices.some(i=>i.sourceId==='baltimore'));
 }
});

test('NYC long-trailer stops require independent access evidence even when both providers would agree',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const route=baseRoute([[40.8,-73.87],[40.72,-73.91]],[{road:'Food Center Dr',lengthMeters:10000}]);
 for(const origin of [{lat:40.8,lng:-73.87,label:'600 Food Center Dr, Bronx, NY 10474'},{lat:40.72,lng:-73.91,nycCounty:true},{lat:40.65,lng:-73.8,label:'148-18 134th St, Jamaica, NY 11430'}]){
  const checked=applyCommercialRouteAudit(route,profile,{origin});
  assert.equal(checked.guidanceEligible,false);
  assert.equal(checked.criticalNotices[0].code,'nycTrailerAccessUnverified');
  assert.ok(checked.independentAudit.sources.some(x=>x.id==='nycSize'));
  assert.match(reviewPresentation(checked).message,/trailer length with NYC DOT/);
  assert.equal(auditCommercialRoute(route,{...profile,trailerLengthFt:48},{origin}).status,'clear');
 }
 for(const label of ['Newark, NJ','Hempstead, NY','Bronx Rd, Newark, NJ','New York Ave, Union City, NJ']){
  assert.equal(auditCommercialRoute(route,profile,{destination:{lat:40.74,lng:-74.03,label}}).status,'clear');
 }
 assert.equal(auditCommercialRoute(route,profile,{origin:{lat:31,lng:-80,label:'Bronx, NY'}}).status,'clear');
});

test('both geocoders recognize NYC county evidence without trusting county names in other states',async()=>{
 const {resolveTruckStop}=await import('../api/truck-route.mjs');
 for(const id of ['here','tomtom'])for(const state of ['NY','VA']){
  const address=id==='here'?{stateCode:state,county:'Richmond County'}:{countrySubdivision:state,countrySecondarySubdivision:'Richmond'};
  const item={address,position:{lat:40.6,lng:-74.1,lon:-74.1}};
  const resolved=await resolveTruckStop('Example Street',{id,key:'test'},async()=>Response.json({items:[item],results:[item]}));
  assert.equal(Boolean(resolved.nycCounty),state==='NY');
 }
});

test('unlabeled pins in every borough preserve the local trailer review without a through-trip veto',async()=>{
 const {boroughAt}=await import('../src/assets/routing/nyc-stop.mjs');
 const route=baseRoute([[40.8,-73.87],[40.72,-73.91]],[{road:'Local Road',lengthMeters:10000}]);
 const stops=[[40.8032,-73.8727,'Bronx'],[40.7196,-73.9151,'Queens'],[40.6657,-73.806,'Queens'],
  [40.75,-73.99,'Manhattan'],[40.65,-73.95,'Brooklyn'],[40.58,-74.15,'Staten Island']];
 for(const [lat,lng,name] of stops){
  assert.equal(boroughAt(lat,lng),name);
  for(const label of [undefined,'Newark, NJ']){
   const audit=auditCommercialRoute(route,profile,{destination:{lat,lng,label}});
   assert.equal(audit.criticalNotices[0].code,'nycTrailerAccessUnverified');
   assert.deepEqual(audit.criticalNotices[0].stopRoles,['destination']);
   assert.ok(audit.sources.some(s=>s.id==='nycBoundaries'));
  }
  assert.equal(auditCommercialRoute(route,{...profile,trailerLengthFt:48},{origin:{lat,lng}}).status,'clear');
 }
 assert.equal(auditCommercialRoute(route,profile).status,'clear');
 for(const [lat,lng] of [[40.692,-74.1811],[40.74,-74.03],[40.71,-73.66],[NaN,0],[null,null]]){
  assert.equal(boroughAt(lat,lng),null);
  assert.equal(auditCommercialRoute(route,profile,{origin:{lat,lng}}).status,'clear');
 }
});

test('White House access review distinguishes named streets from a sign or a nearby through street',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const candidate=(road,geometryIndex=0)=>baseRoute([[38.8988,-77.0351],[38.92,-77.02]],
  [{road,geometryIndex,instruction:'Pass E Executive Ave NW',lengthMeters:10000}]);
 for(const road of ['E Executive Ave NW','West Executive Avenue N.W.']){
  const checked=applyCommercialRouteAudit(candidate(road),profile);
  assert.equal(checked.guidanceEligible,false);
  assert.equal(checked.criticalNotices[0].geometryIndex,0);
  assert.match(reviewPresentation(checked).message,/receiving office/);
  assert.equal(auditCommercialRoute(candidate(road,1),profile).status,'clear');
 }
 const label='1600 Pennsylvania Ave NW, Washington, DC 20500';
 const through=candidate('Pennsylvania Ave NW');
 assert.equal(auditCommercialRoute(through,profile).status,'clear');
 assert.equal(auditCommercialRoute(through,profile,{origin:{lat:40,lng:-78,label}}).status,'clear');
 const checked=auditCommercialRoute(through,profile,{origin:{lat:38.8979,lng:-77.0366,label}});
 assert.deepEqual(checked.criticalNotices[0].stopRoles,['origin']);
 assert.equal(checked.criticalNotices[0].code,'whiteHouseAccessUnverified');
});

test('Florida express lanes and the Pulaski Skyway are independent truck checks at the maneuver',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const south=[25.8109,-80.2059],north=[40.7083,-74.177];
 const check=(road,geometryIndex,profileToUse=profile,signOnly=false)=>applyCommercialRouteAudit(
   baseRoute([south,north],[{road,geometryIndex,signOnly,lengthMeters:10000}]),profileToUse);
 for(const [code,i,names] of [
  ['florida95TruckRestriction',0,['I-95 Express Toll','95 Express','Interstate 95 Express Lanes N']],
  ['pulaskiTruckRestriction',1,['Pulaski Skwy N','Pulaski Skyway','Pulaski Skyway South']]
 ]){
  for(const name of names){
   const result=check(name,i);
   assert.equal(result.guidanceEligible,false);
   assert.equal(result.criticalNotices[0].code,code);
   assert.equal(result.criticalNotices[0].geometryIndex,i);
   assert.equal(check(name,1-i).guidanceEligible,true);
   assert.equal(check(name,i,profile,true).guidanceEligible,true);
   const view=reviewPresentation({crossCheck:{status:'blocked',secondary:{criticalNoticeCodes:[code]}}});
   assert.equal(view.showSteps,false);
   assert.match(view.message,/95 Express|Pulaski/);
  }
 }
 for(const name of ['I-95','I-95 N','I-95 Expressway','Turn toward 95 Express','I-95 Exit 7'])assert.equal(check(name,0).guidanceEligible,true);
 for(const name of ['Pulaski Hwy','US-1 Truck','US-9 N','Exit for Pulaski Skyway'])assert.equal(check(name,1).guidanceEligible,true);
 assert.equal(check('I-95 Express Toll',0,{axleCount:2,trailerCount:0}).guidanceEligible,true);
 assert.equal(check('I-95 Express Toll',0,{axleCount:2,trailerCount:1}).guidanceEligible,false);
});

test('Orlando I-4 Express excludes trailers and three or more axles at the actual lane only',async()=>{
 const {reviewPresentation}=await import('../src/assets/routing/ui-core.mjs');
 const {dispatchRequest}=await import('../src/assets/routing/route-cross-check-ui.mjs');
 const run=(road,vehicle=profile,signOnly=false,geometryIndex=0)=>applyCommercialRouteAudit(
  baseRoute([[28.4837,-81.4432],[27.96,-82.44]],[{road,signOnly,geometryIndex,lengthMeters:10000}]),vehicle);
 for(const road of ['I-4 Express E','I4 Express West','Interstate Highway 4 Express Toll','I-4 Express Lanes WB']){
  const r=run(road);
  assert.equal(r.guidanceEligible,false);
  assert.deepEqual(r.criticalNotices.map(x=>[x.code,x.geometryIndex]),[['florida4TruckRestriction',0]]);
  assert.equal(r.independentAudit.sources[0].id,'florida4');
  assert.equal(run(road,profile,true).guidanceEligible,true);
  assert.equal(run(road,profile,false,1).guidanceEligible,true);
  assert.equal(run(road,{axleCount:2,trailerCount:0}).guidanceEligible,true);
  assert.equal(run(road,{axleCount:3,trailerCount:0}).guidanceEligible,false);
  assert.equal(run(road,{axleCount:2,trailerCount:1}).guidanceEligible,false);
 }
 for(const name of ['I-4 E','Interstate Highway 4','I-4 Expressway','To I-4 Express','Express E','FL 4 Express','I-4 Exit 75','SR 4 Express'])assert.equal(run(name).guidanceEligible,true);
 const crossCheck={status:'blocked',secondary:{criticalNoticeCodes:['florida4TruckRestriction','florida95TruckRestriction']}};
 const view=reviewPresentation({crossCheck});
 assert.equal(view.showSteps,false);
 assert.match(view.message,/I-4 Express.*95 Express/);
 assert.match(dispatchRequest(crossCheck),/I-4 Express[\s\S]+95 Express/);
});

test('Houston frontage review follows the requested stop, never a through road or a separate dock',()=>{
 const grb={lat:29.7529,lng:-95.3584,label:'1001 Avenida de las Americas, Houston, TX'};
 const route=baseRoute([[29.751,-95.359],[29.7529,-95.3584]],[{road:'Avenida de las Americas',lengthMeters:200}],200);
 for(const side of ['origin','destination']){
  const check=applyCommercialRouteAudit(route,profile,{[side]:grb});
  assert.equal(check.guidanceEligible,false);
  assert.deepEqual(check.criticalNotices[0].stopRoles,[side]);
  assert.equal(check.criticalNotices[0].code,'houstonDockUnverified');
  assert.match(check.independentAudit.sources[0].url,/grbhouston/);
 }
 for(const stop of [null,{...grb,label:'Dock 7'},{...grb,lat:32.78},{...grb,label:'11001 Avenida de las Americas'},{...grb,label:'1001 Avenida de las Americas Annex'}])
  assert.equal(applyCommercialRouteAudit(route,profile,{origin:stop}).guidanceEligible,true);
});

test('Georgia venue addresses prompt both dock checks without declaring a road illegal',()=>{
 const origin={lat:33.758,lng:-84.397,label:'285 Andrew Young International Blvd NW, Atlanta, GA'};
 const destination={lat:32.086,lng:-81.086,label:'1 International Drive, Savannah, GA'};
 const check=applyCommercialRouteAudit(baseRoute([[33.758,-84.397],[32.086,-81.086]],[]),profile,{origin,destination});
 assert.deepEqual(check.notices.map(n=>[n.code,n.stopRoles,n.blocking]),[
  ['atlantaDockReview',['origin'],false],['savannahDockReview',['destination'],false]]);
 assert.equal(check.guidanceEligible,true);
 assert.deepEqual(check.independentAudit.sources.map(s=>s.id),['gwcc','scc']);
});

test('identical coordinates stop before any provider route request',async()=>{
 let calls=0;
 const stop={lat:32.7743,lng:-96.8014};
 await assert.rejects(()=>calculateTruckRoute({origin:stop,destination:{...stop,label:'Other name'},profile},{
  fetcher:async()=>{calls++;throw Error('unexpected provider call')},providers:[{id:'here',key:'fixture'}]}),/same location/);
 assert.equal(calls,0);
});
