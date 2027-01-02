import test from'node:test';
import assert from'node:assert/strict';
import{clearSelectedStop,consensusRequestTarget,selectedStopFromInput,transformTruckRouteRequest,writeSelectedStop}from'../src/assets/routing/route-stop-adapter.mjs';

const input=(value,dataset={})=>({value,dataset:{...dataset}});

test('exact selected commercial stop becomes a coordinate payload',()=>{
 const destination=input('4701 Peoria St, Denver, CO 80239',{
  selectedLat:'39.781',selectedLng:'-104.847',selectedLabel:'4701 Peoria St, Denver, CO 80239',
  selectedType:'Point Address',selectedPrecise:'true',selectedConfidence:'0.98',selectedId:'denver-stop'
 });
 assert.deepEqual(selectedStopFromInput(destination),{
  lat:39.781,lng:-104.847,label:'4701 Peoria St, Denver, CO 80239',resultType:'Point Address',confidence:0.98,id:'denver-stop'
 });
 const body=transformTruckRouteRequest({origin:{address:'Cheyenne, WY'},destination:{address:'Denver, CO'}},{destinationInput:destination});
 assert.equal(body.origin.address,'Cheyenne, WY');
 assert.equal(body.destination.lat,39.781);
 assert.equal(body.destination.label,'4701 Peoria St, Denver, CO 80239');
});

test('edited, broad or invalid selections fail closed to normal server geocoding',()=>{
 for(const candidate of[
  input('Denver, CO',{selectedLat:'39.74',selectedLng:'-104.99',selectedLabel:'Denver, CO',selectedPrecise:'false'}),
  input('4701 Peoria Street',{selectedLat:'39.78',selectedLng:'-104.85',selectedLabel:'4701 Peoria St',selectedPrecise:'true'}),
  input('Bad coordinate',{selectedLat:'999',selectedLng:'-104.85',selectedLabel:'Bad coordinate',selectedPrecise:'true'})
 ])assert.equal(selectedStopFromInput(candidate),null);
 const fallback={origin:{address:'Cheyenne'},destination:{address:'Denver'}};
 assert.deepEqual(transformTruckRouteRequest(fallback,{destinationInput:input('Denver')}),fallback);
});

test('selection metadata writes, clears and survives safe stop swapping',()=>{
 const origin=input(''),destination=input('');
 writeSelectedStop(origin,{lat:41.14,lng:-104.82,label:'611 E Carlson St, Cheyenne, WY 82009',resultType:'Point Address',precise:true,confidence:1,id:'origin'});
 assert.equal(origin.dataset.selectedLabel,'611 E Carlson St, Cheyenne, WY 82009');
 assert.equal(origin.dataset.selectedPrecise,'true');
 clearSelectedStop(origin);
 assert.deepEqual(origin.dataset,{});
 writeSelectedStop(destination,{lat:39.78,lng:-104.85,label:'4701 Peoria St, Denver, CO 80239',resultType:'POI',precise:true});
 assert.equal(selectedStopFromInput({...destination,value:'4701 Peoria St, Denver, CO 80239'}).resultType,'POI');
});

test('request transformation never mutates the caller body',()=>{
 const body={origin:{address:'A'},destination:{address:'B'},profile:{heightInches:162}};
 const exact=input('Exact',{selectedLat:'1',selectedLng:'2',selectedLabel:'Exact',selectedPrecise:'true'});
 const transformed=transformTruckRouteRequest(body,{originInput:exact});
 assert.notEqual(transformed,body);
 assert.deepEqual(body,{origin:{address:'A'},destination:{address:'B'},profile:{heightInches:162}});
 assert.equal(transformed.origin.lat,1);
});

test('standard route requests are upgraded to the consensus endpoint only',()=>{
 assert.equal(consensusRequestTarget('/api/truck-route'),'/api/truck-route-consensus');
 assert.equal(consensusRequestTarget('/api/truck-route?test=1'),'/api/truck-route-consensus?test=1');
 assert.equal(consensusRequestTarget('/api/truck-route-health'),'/api/truck-route-health');
 assert.equal(consensusRequestTarget('/api/truck-location-search'),'/api/truck-location-search');
 const absolute=consensusRequestTarget('https://example.com/api/truck-route?x=1');
 assert.equal(absolute,'https://example.com/api/truck-route-consensus?x=1');
});

test('a pasted dispatch gate requires confirmation and stays fixed without geocoding',()=>{
 const originInput=input(' 40.719600, -73.915100 ');
 const destinationInput=input('575 Example Road, Example, NY');
 const original={origin:{address:'Original gate'},destination:{address:destinationInput.value},profile:{trailerLengthFt:53}};
 for(const gatePinsConfirmed of [undefined,false,'true',1])assert.throws(()=>transformTruckRouteRequest(original,{originInput,destinationInput,gatePinsConfirmed}),/dispatch/);
 const sent=transformTruckRouteRequest(original,{originInput,destinationInput,gatePinsConfirmed:true});
 assert.deepEqual(sent.origin,{lat:40.7196,lng:-73.9151,label:'40.719600, -73.915100'});
 assert.deepEqual(sent.destination,original.destination);
 assert.deepEqual(sent.profile,original.profile);
 assert.equal(original.origin.address,'Original gate');
 assert.equal(sent.gatePinsConfirmed,undefined);
});

test('ambiguous, unparseable and coarse pins never fall back to address lookup',async()=>{
 const {looksLikePin}=await import('../src/assets/routing/route-stop-adapter.mjs');
 for(const value of ['40.71,-73.91','40.712312,','91.4567, -73.4567','40.1234, -181.9912','40.1234; -73.1199','40.1234 -73.1199','40.1234, −73.9237','40.8134, -73.9999 extra','-122.2008, 37.7470']){
  assert.equal(looksLikePin(value),true,value);
  assert.throws(()=>transformTruckRouteRequest({destination:{address:value}},{destinationInput:input(value),gatePinsConfirmed:true}),/latitude/,value);
 }
 for(const address of ['1 Hotel Rd, Newark, NJ','55-15 Grand Ave, Maspeth, NY','148-18 134th St, Jamaica, NY','Current GPS location'])assert.equal(looksLikePin(address),false);
});

test('different spellings of the same gate cannot become both stops',()=>{
 const destinationInput=input('40.719600, -73.915100');
 const selected=input('Gate A');
 writeSelectedStop(selected,{lat:40.7196,lng:-73.9151,label:'Gate A'});
 for(const originInput of [input('40.7196,-73.9151'),selected])
  assert.throws(()=>transformTruckRouteRequest({},{originInput,destinationInput,gatePinsConfirmed:true}),/same location/);
});
