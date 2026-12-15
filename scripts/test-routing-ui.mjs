import test from'node:test';
import assert from'node:assert/strict';
import{readFileSync}from'node:fs';
import{formatLocalDateTimeInput,hasBlockingRouteNotice,hasIndependentlyVerifiedGuidance,permittedModePresentation,truckRouteConsensusPath}from'../src/assets/routing/ui-core.mjs';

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

test('web guidance requires an explicit aligned dual-provider result and no blocking notices',()=>{
 const clear={guidanceEligible:true,criticalNotices:[],notices:[],crossCheck:{status:'aligned',guidanceEligible:true}};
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
