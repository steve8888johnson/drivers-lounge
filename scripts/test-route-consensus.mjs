import test from'node:test';
import assert from'node:assert/strict';
import{applyRouteConsensus,compareCommercialRoutes}from'../src/assets/routing/route-consensus.mjs';

const route=(provider,geometry,overrides={})=>({
 provider,guidanceEligible:true,distanceMeters:100000,durationSeconds:5400,geometry,
 steps:[{road:'I-25',instruction:'Continue on I-25',geometryIndex:0},{road:'I-70',instruction:'Continue on I-70',geometryIndex:geometry.length-1}],
 notices:[],criticalNotices:[],...overrides
});
const line=[[41.14,-104.82],[40.6,-104.9],[40.0,-104.95],[39.78,-104.85]];

test('closely aligned professional routes remain eligible after cross-check',()=>{
 const secondary=line.map(([lat,lng],index)=>[lat+(index?0.0004:0),lng+(index?0.0004:0)]);
 const comparison=compareCommercialRoutes(route('HERE',line),route('TomTom',secondary,{distanceMeters:103000,durationSeconds:5600}));
 assert.equal(comparison.status,'aligned');
 assert.equal(comparison.guidanceEligible,true);
 assert.equal(comparison.notice.blocking,false);
 assert.ok(comparison.metrics.meanSeparationMeters<1500);
});

test('material geometry divergence blocks unattended guidance',()=>{
 const far=[[41.14,-104.82],[41.0,-102.5],[40.0,-101.5],[39.78,-104.85]];
 const comparison=compareCommercialRoutes(route('HERE',line),route('TomTom',far,{distanceMeters:150000,durationSeconds:8000}));
 assert.equal(comparison.status,'blocked');
 assert.equal(comparison.guidanceEligible,false);
 assert.equal(comparison.notice.severity,'critical');
 assert.match(comparison.reasons.join(' '),/diverge/i);
});

test('a provider critical restriction always blocks consensus',()=>{
 const secondary=route('TomTom',line,{guidanceEligible:false,criticalNotices:[{code:'truckRestriction',severity:'critical'}]});
 const comparison=compareCommercialRoutes(route('HERE',line),secondary);
 assert.equal(comparison.status,'blocked');
 assert.match(comparison.reasons[0],/critical restriction/i);
});

test('moderate provider disagreement requires parked review',()=>{
 const alternate=[[41.14,-104.82],[40.6,-104.88],[40.0,-104.90],[39.78,-104.85]];
 const comparison=compareCommercialRoutes(route('HERE',line),route('TomTom',alternate,{distanceMeters:114000,durationSeconds:6500,steps:[{road:'US-85'},{road:'I-76'}]}));
 assert.equal(comparison.status,'review');
 assert.equal(comparison.notice.blocking,true);
 assert.ok(comparison.metrics.p95SeparationMeters<12000);
});

test('applying consensus preserves notices and fails closed',()=>{
 const primary={origin:{label:'A'},destination:{label:'B'},route:route('HERE',line,{notices:[{code:'providerInfo',severity:'info'}]})};
 const secondary={route:route('TomTom',[[41.14,-104.82],[40.8,-100],[39.78,-104.85]],{distanceMeters:180000})};
 const result=applyRouteConsensus(primary,secondary);
 assert.equal(result.route.guidanceEligible,false);
 assert.equal(result.route.notices[0].code,'providerInfo');
 assert.equal(result.route.notices.at(-1).code,'providerRouteDisagreement');
 assert.ok(result.route.criticalNotices.length>=1);
 assert.equal(result.crossCheck.secondary.provider,'TomTom');
});

const checkLabels=(a,b)=>compareCommercialRoutes(route('A',line,{steps:[{road:a}]}),route('B',line,{steps:[{road:b}]}));
test('explicit numbered highway variants match while distinct routes and missing names do not',()=>{
 for(const [a,b] of [['US Highway 22','US-22'],['Interstate Highway 5 N','I-5'],['State Highway 9B','SR-9B']])
  assert.equal(checkLabels(a,b).status,'aligned');
 for(const [a,b] of [['North Main St','Main St'],['US-22','US-22 Business'],['I-35E','I-35W'],['I-5','I-5 truck byp'],['',''],['US-22','SR-22']])
  assert.equal(checkLabels(a,b).status,'review');
});

test('highway compass variants require a shared ordered leg and close overall geometry',()=>{
 const steps=(a,b)=>[{road:a,geometryIndex:0},{road:b,geometryIndex:2},{geometryIndex:3}];
 const left=route('A',line,{steps:steps('Outer Beltway','Outer Beltway')});
 const right=route('B',line,{steps:steps('Outer Beltway W','Outer Beltway N')});
 assert.equal(compareCommercialRoutes(left,right).roads.aliases[0].method,'compass-labels');
 assert.equal(compareCommercialRoutes(left,{...right,steps:steps('Outer Beltway N','Outer Beltway N')}).status,'review');
 assert.equal(compareCommercialRoutes(left,{...right,geometry:[line[0],[40,-100],...line.slice(2)]}).roads.aliases.length,0);
 assert.equal(compareCommercialRoutes(left,{...right,steps:right.steps.map(s=>({...s,geometryIndex:0}))}).status,'review');
});

test('number aliases require corroboration on two long co-located legs in travel order',()=>{
 const steps=(road,numbers=[],a=line[0],b=line[1])=>[{road,roadNumbers:numbers,coordinate:a},{coordinate:b}];
 const left=route('A',line,{steps:steps('I-75')});
 const compare=steps=>compareCommercialRoutes(left,route('B',line,{steps}));
 assert.equal(compare(steps('Fisher Fwy',['I-75'])).roads.aliases[0].method,'number-and-leg');
 for(const other of [steps('Fisher Fwy Ramp',['I-75']),steps('Fisher Fwy',['I-76']),steps('Fisher Fwy',['I-75'],line[1],line[0]),steps('Fisher Fwy',['I-75'],line[0],line[0])])
  assert.equal(compare(other).status,'review');
});
