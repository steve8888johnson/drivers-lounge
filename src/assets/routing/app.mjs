import{refreshRoutingPolicyStatus,supportsAddressAudit}from'./routing-policy-ui.mjs';
import{
  distanceMeters,
  nearestGeometryDistance,
  normalizeTruckProfile,
  routeSummary,
  validateTruckProfile
}from'./core.mjs';
import{confirmDeparture}from'./departure-guard.mjs';
import{reviewArrival,setReviewedRoute,currentVerification,reviewPresentation,formatLocalDateTimeInput,hasIndependentlyVerifiedGuidance,permittedModePresentation,truckRouteConsensusPath}from'./ui-core.mjs';
import{dispatchRouteResponse,transformTruckRouteRequest,looksLikePin,gatePin}from'./route-stop-adapter.mjs';

if(!document.querySelector('link[data-routing-polish]')){
 const polish=document.createElement('link');polish.rel='stylesheet';polish.href='/assets/routing/routing-polish.css';polish.dataset.routingPolish='true';document.head.append(polish);
}

const $=(selector,root=document)=>root.querySelector(selector);
const $$=(selector,root=document)=>[...root.querySelectorAll(selector)];
const PROFILE_KEY='dl-routing-profile-v1';
let reviewTimer,checkingDeparture=false;

const state={
  map:null,route:null,origin:null,destination:null,routeLine:null,startMarker:null,endMarker:null,truckMarker:null,
  originCoordinate:null,watchId:null,wakeLock:null,stepIndex:0,lastSpokenStep:-1,lastPromptBand:'',offRouteHits:0,
  guidanceFrozen:false,cumulative:[],latestPosition:null,calculating:false,requestRevision:0
};

function setStatus(message,tone=''){
  const element=$('#route-status');if(!element)return;element.textContent=message;element.className=`inline-status ${tone}`.trim();
}
function mapMessage(message,tone=''){
  const element=$('#map-message');if(!element)return;element.textContent=message;element.className=`map-message ${tone}`.trim();element.hidden=!message;
}
function setLoading(active){$('#map-loading').hidden=!active;$('#calculate-route').disabled=active;}
function formatMiles(meters,digits=1){const miles=Number(meters||0)/1609.344;return`${miles>=10?Math.round(miles):miles.toFixed(digits)} mi`;}
function formatDuration(seconds){const minutes=Math.max(0,Math.round(Number(seconds||0)/60)),hours=Math.floor(minutes/60),remainder=minutes%60;return hours?`${hours} hr ${remainder} min`:`${remainder} min`;}
function escapeText(value){return String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').trim();}
function speak(message){
  if(window.DL_NATIVE){if(message)void window.DL_NATIVE.speak(message);return;}
  if(!message||!('speechSynthesis'in window))return;
  speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(message);utterance.rate=.98;utterance.pitch=1;utterance.volume=1;speechSynthesis.speak(utterance);
}
function safeJsonParse(value){try{return JSON.parse(value)}catch{return null}}

const presets={
  'standard-semi':{heightFt:13,heightIn:6,widthFt:8,widthIn:6,overallLengthFt:72,trailerLengthFt:53,grossWeightLb:80000,currentWeightLb:80000,axleCount:5,trailerAxleCount:2,trailerCount:1,singleAxleGroupLb:12000,tandemAxleGroupLb:34000,tripleAxleGroupLb:0},
  'straight-truck':{heightFt:13,heightIn:0,widthFt:8,widthIn:6,overallLengthFt:40,trailerLengthFt:0,grossWeightLb:54000,currentWeightLb:45000,axleCount:3,trailerAxleCount:0,trailerCount:0,singleAxleGroupLb:12000,tandemAxleGroupLb:34000,tripleAxleGroupLb:0},
  hotshot:{heightFt:13,heightIn:6,widthFt:8,widthIn:6,overallLengthFt:65,trailerLengthFt:40,grossWeightLb:40000,currentWeightLb:30000,axleCount:5,trailerAxleCount:2,trailerCount:1,singleAxleGroupLb:12000,tandemAxleGroupLb:20000,tripleAxleGroupLb:0}
};

function readProfileForm(){
 const selectedHazmat=$('#hazmat-enabled').checked?$$('#hazmat-categories option:checked').map(option=>option.value):[];
 return normalizeTruckProfile({
  preset:$('#vehicle-preset').value,
  heightFt:$('#height-ft').value,heightIn:$('#height-in').value,widthFt:$('#width-ft').value,widthIn:$('#width-in').value,
  overallLengthFt:$('#overall-length').value,trailerLengthFt:$('#trailer-length').value,
  grossWeightLb:$('#gross-weight').value,currentWeightLb:$('#current-weight').value,axleCount:$('#axle-count').value,
  trailerAxleCount:$('#trailer-axles').value,trailerCount:$('#trailer-count').value,
  singleAxleGroupLb:$('#single-axle').value,tandemAxleGroupLb:$('#tandem-axle').value,tripleAxleGroupLb:$('#triple-axle').value,
  hazmatCategories:selectedHazmat,tunnelCategory:$('#tunnel-category').value,avoidTolls:$('#avoid-tolls').checked,
  routePreference:$('#route-preference').value,permittedLoad:$('#permitted-load').checked
 });
}
function syncPermittedMode({announce=false}={}){
 const enabled=$('#permitted-load').checked,presentation=permittedModePresentation(enabled),button=$('#calculate-route');
 button.textContent=presentation.buttonText;button.classList.toggle('permit-action',enabled);button.dataset.permitted=String(enabled);
 if(announce&&enabled){setStatus(presentation.status,'warning');mapMessage('Issued permits control this movement. Open the permitted-load workflow and verify every state route before departure.','bad');}
 else if(announce){setStatus('Standard-truck routing selected. Confirm the profile and build a fresh commercial route.');mapMessage('');}
}
function writeProfileForm(profileInput){
 const profile=normalizeTruckProfile(profileInput),feet=Math.floor(profile.heightInches/12),inches=Math.round(profile.heightInches-feet*12),widthFeet=Math.floor(profile.widthInches/12),widthInches=Math.round(profile.widthInches-widthFeet*12);
 $('#vehicle-preset').value=profile.preset||'custom';$('#height-ft').value=feet||13;$('#height-in').value=inches;$('#width-ft').value=widthFeet||8;$('#width-in').value=widthInches;
 $('#overall-length').value=profile.overallLengthFt||72;$('#trailer-length').value=profile.trailerLengthFt||0;$('#gross-weight').value=profile.grossWeightLb||80000;$('#current-weight').value=profile.currentWeightLb||profile.grossWeightLb||80000;
 $('#axle-count').value=profile.axleCount||5;$('#trailer-axles').value=profile.trailerAxleCount||0;$('#trailer-count').value=profile.trailerCount||0;$('#single-axle').value=profile.singleAxleGroupLb||'';$('#tandem-axle').value=profile.tandemAxleGroupLb||'';$('#triple-axle').value=profile.tripleAxleGroupLb||'';
 $('#hazmat-enabled').checked=profile.hazmatCategories.length>0||Boolean(profile.tunnelCategory);$('#hazmat-editor').hidden=!$('#hazmat-enabled').checked;$$('#hazmat-categories option').forEach(option=>option.selected=profile.hazmatCategories.includes(option.value));$('#tunnel-category').value=profile.tunnelCategory||'';
 $('#avoid-tolls').checked=profile.avoidTolls;$('#route-preference').value=profile.routePreference||'fast';$('#permitted-load').checked=profile.permittedLoad;
 syncPermittedMode();updateProfileStatus();
}
function profileSummary(profile=readProfileForm()){
 const heightFeet=Math.floor(profile.heightInches/12),heightInches=Math.round(profile.heightInches-heightFeet*12),widthFeet=Math.floor(profile.widthInches/12),widthInches=Math.round(profile.widthInches-widthFeet*12);
 return`${heightFeet} ft ${heightInches} in · ${widthFeet} ft ${widthInches} in · ${profile.overallLengthFt||'—'} ft · ${Number(profile.currentWeightLb||0).toLocaleString()} lb`;
}
function updateProfileStatus(){
 const validation=validateCurrentProfile(),status=$('#profile-status');$('#profile-summary').textContent=profileSummary(validation.profile);
 if(validation.errors.length){status.textContent=validation.errors[0];status.className='inline-status bad';}
 else if(validation.warnings.length){status.textContent=validation.warnings.join(' ');status.className='inline-status warning';}
 else{status.textContent='Complete profile ready for commercial route calculation.';status.className='inline-status good';}
 updateReadiness();
}
function saveProfile(){
 const validation=validateCurrentProfile();
 if(validation.profile.permittedLoad){localStorage.setItem(PROFILE_KEY,JSON.stringify({...validation.profile,savedAt:new Date().toISOString()}));setStatus('Permitted-load profile saved. Continue in Permitted Loads to import and verify the issued routes.','warning');syncPermittedMode();return true;}
 if(!validation.ready){$('#profile-editor').hidden=false;$('#profile-toggle').setAttribute('aria-expanded','true');setStatus(validation.errors[0],'bad');return false;}
 localStorage.setItem(PROFILE_KEY,JSON.stringify({...validation.profile,savedAt:new Date().toISOString()}));setStatus('Truck profile saved on this device.','good');updateProfileStatus();return true;
}
function loadProfile(){
 const saved=safeJsonParse(localStorage.getItem(PROFILE_KEY));writeProfileForm(saved||presets['standard-semi']);
}
function applyPreset(name){if(name==='custom')return;writeProfileForm({...presets[name],preset:name,avoidTolls:$('#avoid-tolls').checked,routePreference:$('#route-preference').value});}

function routeFresh(){return currentVerification(state.route);}
function refreshParkedReview(){
 clearTimeout(reviewTimer);
 if(!state.route||state.watchId!==null)return;
 const route=state.route,view=reviewPresentation(route);
 if(view.showSteps){
  const deadline=Math.min(Date.parse(route.calculatedAt)+3600000,Date.parse(route.safetyRecord.expiresAt));
  reviewTimer=setTimeout(refreshParkedReview,Math.max(1,deadline-Date.now()));
 }else{
  $('#route-confirmed').checked=false;
  $('#maneuver-list').replaceChildren();
  $('#maneuver-list').closest('details').hidden=true;
  $('#route-review h2').textContent=view.heading;
  $('#provider-name').className='status-chip '+view.badge;
  state.routeLine?.setStyle(view.line);
  mapMessage(view.message,'bad');setStatus(view.message,'bad');
 }
 updateReadiness();
}
function validateCurrentProfile(){
 const {profile,errors,warnings}=validateTruckProfile(readProfileForm());
 if($('#hazmat-enabled').checked&&!profile.hazmatCategories.length)errors.push('Select a hazardous-material category before requesting a placarded route.');
 return{profile,errors,warnings,ready:errors.length===0};
}
function readinessItems(){
 const items=[];const origin=$('#origin').value.trim(),destination=$('#destination').value.trim(),validation=validateCurrentProfile();
 items.push({ok:Boolean(origin&&destination),text:origin&&destination?'Origin and destination entered.':'Enter an origin and destination.'});
 items.push({ok:validation.ready,text:validation.ready?'Complete truck profile passes local validation.':validation.errors[0]||'Complete the truck profile.'});
 if(validation.warnings.length)items.push({ok:false,warning:true,text:validation.warnings[0]});
 if(state.route){
  const verified=hasIndependentlyVerifiedGuidance(state.route);
  items.push({ok:verified,text:verified?'Two routing providers agreed with no blocking notices.':'Guidance is locked: the route did not clear the two-provider check.'});
  if(state.route.guidanceEligible)items.push({ok:routeFresh(),text:routeFresh()?'Route verification is current.':'Route verification expired or does not match. Recalculate while parked.'});
  if(!state.map)items.push({ok:false,text:'The map must load before live guidance.'});
 }else items.push({ok:false,text:'Two commercial routing providers must agree, with no blocking notices.'});
 return items;
}
function updateReadiness(){
 const profile=readProfileForm(),list=$('#readiness-list');
 if(profile.permittedLoad){
  const presentation=permittedModePresentation(true),items=[{ok:true,text:'Permitted-load mode selected.'},{ok:false,text:'Import and confirm every controlling state permit before guidance.'},{ok:false,text:'Resolve missing states, route gaps, border mismatches and expired restrictions.'}];
  list.replaceChildren(...items.map(item=>{const li=document.createElement('li');li.className=item.ok?'good':'bad';li.textContent=item.text;return li}));
  $('#readiness-chip').textContent=presentation.chip;$('#readiness-chip').className='status-chip warning';$('#readiness-heading').textContent=presentation.heading;$('#start-guidance').disabled=true;return false;
 }
 const items=readinessItems();list.replaceChildren(...items.map(item=>{const li=document.createElement('li');li.className=item.ok?'good':item.warning?'':'bad';li.textContent=item.text;return li}));
 const ready=items.every(item=>item.ok||item.warning)&&hasIndependentlyVerifiedGuidance(state.route)&&routeFresh()&&Boolean(state.map);$('#readiness-chip').textContent=ready?'Ready for parked review':'Not ready';$('#readiness-chip').className=`status-chip ${ready?'good':'warning'}`;$('#readiness-heading').textContent=ready?'Route candidate ready for parked review':state.route?'Live guidance is locked':'Complete the route and profile';
 const confirmed=$('#route-confirmed').checked;$('#start-guidance').disabled=checkingDeparture||!(ready&&confirmed);return ready;
}
let confirmedStops='';
const gateKey=()=>JSON.stringify([$('#origin').value,$('#destination').value]);
function resetGatePins(){
 confirmedStops='';$('#confirm-gate-pins').checked=false;
 $('#gate-pin-option').hidden=![$('#origin'),$('#destination')].some(input=>looksLikePin(input.value));
}
function clearCalculatedRoute({keepInputs=true}={}){
 clearTimeout(reviewTimer);state.requestRevision++;
 stopGuidance('');state.route=null;state.origin=null;state.destination=null;state.cumulative=[];$('#route-review').hidden=true;$('#route-confirmed').checked=false;$('#fit-route').disabled=true;$('#map-empty').hidden=false;mapMessage('');
 for(const layerName of['routeLine','startMarker','endMarker','truckMarker']){const layer=state[layerName];if(layer&&state.map)state.map.removeLayer(layer);state[layerName]=null;}
 if(!keepInputs){$('#origin').value='';$('#destination').value='';state.originCoordinate=null;resetGatePins();}
 setReviewedRoute(null);document.dispatchEvent(new CustomEvent('routing-review-cleared'));setStatus('No route has been calculated.');updateReadiness();
}

function initMap(){
 if(!window.L){mapMessage('The map library did not load. Route calculations can still be reviewed as text, but guidance is disabled.','bad');return;}
 state.map=L.map('truck-map',{zoomControl:false,preferCanvas:true}).setView([39,-98],4);L.control.zoom({position:'bottomright'}).addTo(state.map);
 L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(state.map);
}
function markerIcon(kind){return L.divIcon({className:'',html:`<div class="route-${kind}-marker">${kind==='start'?'A':'B'}</div>`,iconSize:[30,30],iconAnchor:[15,15]});}
function truckIcon(){return L.divIcon({className:'',html:'<div class="truck-marker">🚛</div>',iconSize:[38,38],iconAnchor:[19,19]});}
function drawRoute(){
 if(!state.map||!state.route)return;for(const name of['routeLine','startMarker','endMarker'])if(state[name])state.map.removeLayer(state[name]);
 state.routeLine=L.polyline(state.route.geometry,{...reviewPresentation(state.route).line,weight:7,opacity:.94,lineJoin:'round'}).addTo(state.map);
 const first=state.route.geometry[0],last=state.route.geometry.at(-1);state.startMarker=L.marker(first,{icon:markerIcon('start')}).addTo(state.map);state.endMarker=L.marker(last,{icon:markerIcon('end')}).addTo(state.map);state.map.fitBounds(state.routeLine.getBounds(),{padding:[38,38]});$('#map-empty').hidden=true;$('#fit-route').disabled=false;
 state.cumulative=[0];for(let index=1;index<state.route.geometry.length;index++)state.cumulative[index]=state.cumulative[index-1]+distanceMeters(state.route.geometry[index-1],state.route.geometry[index]);
}
function addNotice(container,message,tone=''){
 const div=document.createElement('div');div.className=`route-notice ${tone}`.trim();div.textContent=message;container.append(div);
}
function renderReview(result,departureTime){
 state.route=result.route;state.origin=result.origin;state.destination=result.destination;drawRoute();
 const view=reviewPresentation(state.route);
 $('#provider-name').className='status-chip '+view.badge;
 $('#route-review h2').textContent=view.heading;
 const details=$('#maneuver-list').closest('details');
 details.open=false;details.hidden=!view.showSteps;
 const summary=routeSummary(state.route);$('#review-distance').textContent=`${summary.miles} mi`;$('#review-duration').textContent=formatDuration(state.route.durationSeconds);$('#review-arrival').textContent=reviewArrival(departureTime,state.route.durationSeconds);$('#provider-name').textContent=state.route.provider||'Commercial provider';
 const stops=$('#resolved-stops');stops.replaceChildren();for(const[type,stop]of[['origin',state.origin],['destination',state.destination]]){const row=document.createElement('div');row.className=`resolved-stop ${type}`;const badge=document.createElement('b');badge.textContent=type==='origin'?'A':'B';const copy=document.createElement('span'),strong=document.createElement('strong'),small=document.createElement('small');strong.textContent=stop.label;small.textContent=`${stop.resultType||'location'} · confidence ${Math.round(Number(stop.confidence||1)*100)}%`;copy.append(strong,small);row.append(badge,copy);stops.append(row);}
 const noticeBox=$('#route-notices');noticeBox.className='notice-list';noticeBox.replaceChildren();if(view.message)addNotice(noticeBox,view.message,'critical');for(const warning of result.profileWarnings||[])addNotice(noticeBox,warning,'warning');if(!state.route.notices.length)addNotice(noticeBox,'No provider notices were returned. This does not guarantee every restriction or temporary condition is known.');for(const notice of state.route.notices)addNotice(noticeBox,`${notice.title}${notice.code?` (${notice.code})`:''}`,notice.severity==='critical'||notice.blocking===true?'critical':'warning');
 const list=$('#maneuver-list');list.replaceChildren();for(const step of view.showSteps?state.route.steps:[]){const li=document.createElement('li'),copy=document.createElement('span'),strong=document.createElement('strong'),small=document.createElement('small'),distance=document.createElement('b');strong.textContent=step.instruction||'Continue';small.textContent=step.road||step.direction||'Road name unavailable';distance.textContent=step.lengthMeters?formatMiles(step.lengthMeters):'';copy.append(strong,small);li.append(copy,distance);list.append(li);}
 $('#route-confirmed').checked=false;$('#route-review').hidden=false;$('#route-review').scrollIntoView({behavior:'smooth',block:'start'});setReviewedRoute(state.route);
 const checked=hasIndependentlyVerifiedGuidance(state.route);
 setStatus(checked?'Cross-checked route ready for parked review.':'Parked review only: this route did not pass independent verification.',checked?'good':'bad');updateReadiness();
}
async function calculateRoute(event){
 event?.preventDefault();if(state.calculating)return;
 if($('#permitted-load').checked){setStatus(permittedModePresentation(true).status,'warning');window.location.assign('/permitted-loads');return;}
 const validation=validateCurrentProfile();if(!validation.ready){$('#profile-editor').hidden=false;$('#profile-toggle').setAttribute('aria-expanded','true');setStatus(validation.errors[0],'bad');updateReadiness();return;}
 const originText=$('#origin').value.trim(),destinationText=$('#destination').value.trim();if(!originText||!destinationText){setStatus('Enter an origin and destination.','bad');return;}
 const gatePinsConfirmed=$('#confirm-gate-pins').checked&&confirmedStops===gateKey();
 try{
  const pins=[gatePin(originText),gatePin(destinationText)];
  if(pins.some(Boolean)&&!gatePinsConfirmed){resetGatePins();throw Error('Confirm each pasted gate pin with dispatch before calculating.');}
 }catch(error){setStatus(error.message,'bad');return;}
 clearCalculatedRoute({keepInputs:true});const revision=state.requestRevision;state.calculating=true;setLoading(true);setStatus('Comparing routes from two commercial providers…');mapMessage('Checking the supplied truck profile and commercial road restrictions.');
 try{
  const localDeparture=$('#departure-time').value;
  const departureTime=localDeparture?new Date(localDeparture).toISOString():null;
  const request=transformTruckRouteRequest({origin:state.originCoordinate||{address:originText},destination:{address:destinationText},departureTime,profile:validation.profile},{originInput:$('#origin'),destinationInput:$('#destination'),gatePinsConfirmed});
  if(!$('#address-audit-option').hidden&&$('#check-addresses').checked)request.previewAddressAudit=true;
  const response=await fetch(truckRouteConsensusPath,{method:'POST',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify(request)});
  const payload=await response.json().catch(()=>null);
  if(revision!==state.requestRevision)return;
  if(!response.ok||!(payload?.route?.geometry?.length>=2)||!Array.isArray(payload.route.steps)||!Array.isArray(payload.route.notices))throw new Error(payload?.error||'The routing service returned no usable route.');
  if(request.previewAddressAudit&&!payload.route.crossCheck?.addressAudit&&payload.route.guidanceEligible)
   throw Error('The address check did not complete. Try again while parked.');
  renderReview(payload,request.departureTime);refreshParkedReview();dispatchRouteResponse(document,payload);mapMessage(reviewPresentation(payload.route).message,'bad');
 }catch(error){if(revision===state.requestRevision){setStatus(error.message,'bad');mapMessage(error.message,'bad');$('#map-empty').hidden=false;}}
 finally{state.calculating=false;setLoading(false);updateReadiness();}
}

function cumulativeRemaining(index){if(!state.cumulative.length)return state.route?.distanceMeters||0;return Math.max(0,state.cumulative.at(-1)-state.cumulative[Math.min(index,state.cumulative.length-1)]);}
function nextStepForIndex(index){
 const steps=state.route?.steps||[];if(!steps.length)return{step:null,index:-1};let found=steps.findIndex(step=>Number(step.geometryIndex)>=index+2);if(found<0)found=steps.length-1;return{step:steps[found],index:found};
}
function maneuverArrow(step){const text=`${step?.action||''} ${step?.direction||''}`.toLowerCase();if(text.includes('left'))return'↰';if(text.includes('right'))return'↱';if(text.includes('u-turn'))return'↶';if(text.includes('roundabout'))return'⟳';if(text.includes('arrive'))return'●';return'↑';}
function guidanceWarning(message){const element=$('#drive-warning');element.textContent=message;element.hidden=!message;}
async function requestWakeLock(){if(!('wakeLock'in navigator)||document.visibilityState!=='visible')return;try{state.wakeLock=await navigator.wakeLock.request('screen');state.wakeLock.addEventListener('release',()=>state.wakeLock=null)}catch{/* Device may refuse wake lock. */}}
function freezeForDeviation(distance,accuracy){
 if(state.guidanceFrozen)return;state.guidanceFrozen=true;guidanceWarning(`ROUTE DEVIATION: ${Math.round(distance)} m from the reviewed route (GPS ±${Math.round(accuracy)} m). Pull over safely. Do not accept an automatic detour.`);mapMessage('Route deviation detected. Guidance is frozen until the route is resolved.','bad');speak('Route deviation. Pull over safely. Do not take an automatic detour.');if(state.watchId!==null)navigator.geolocation.clearWatch(state.watchId);state.watchId=null;window.DL_NATIVE_DIAGNOSTICS?.recordAppEvent?.('guidance-deviation-frozen',{code:'standard'});
}
function updateGuidance(position){
 if(!state.route||state.guidanceFrozen)return;const latitude=position.coords.latitude,longitude=position.coords.longitude,accuracy=Number(position.coords.accuracy||999),point=[latitude,longitude];state.latestPosition=position;
 if(state.truckMarker&&state.map)state.map.removeLayer(state.truckMarker);if(state.map){state.truckMarker=L.marker(point,{icon:truckIcon(),zIndexOffset:1000}).addTo(state.map);state.map.panTo(point,{animate:true,duration:.3});}
 $('#current-speed').textContent=Number.isFinite(position.coords.speed)?String(Math.max(0,Math.round(position.coords.speed*2.23694))):'—';
 if(accuracy>75){guidanceWarning(`GPS accuracy is weak (±${Math.round(accuracy)} m). Route-deviation decisions are paused.`);state.offRouteHits=0;return;}
 const nearest=nearestGeometryDistance(point,state.route.geometry);if(!Number.isFinite(nearest.distance))return;
 const threshold=Math.max(120,accuracy*2.5);if(nearest.distance>threshold)state.offRouteHits++;else{state.offRouteHits=0;guidanceWarning('');}
 if(state.offRouteHits>=3){freezeForDeviation(nearest.distance,accuracy);return;}
 const{step,index}=nextStepForIndex(nearest.index);if(!step)return;
 state.stepIndex=index;const stepDistance=step.coordinate?distanceMeters(point,step.coordinate):0,remaining=cumulativeRemaining(nearest.index);$('#maneuver-icon').textContent=maneuverArrow(step);$('#maneuver-road').textContent=escapeText(step.road||'TRUCK ROUTE').toUpperCase();$('#next-maneuver').textContent=escapeText(step.instruction||'Continue');$('#maneuver-distance').textContent=stepDistance<305?`${Math.max(1,Math.round(stepDistance*3.28084))} ft`:formatMiles(stepDistance);$('#remaining-distance').textContent=formatMiles(remaining);$('#arrival-time').textContent=new Date(Date.now()+state.route.durationSeconds*Math.max(0,remaining/state.route.distanceMeters)*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
 const band=stepDistance<160?'now':stepDistance<500?'quarter':stepDistance<1800?'mile':'';if(index!==state.lastSpokenStep||band&&band!==state.lastPromptBand){state.lastSpokenStep=index;state.lastPromptBand=band;speak(`${band==='mile'?'In about one mile, ':band==='quarter'?'In a quarter mile, ':band==='now'?'Now, ':''}${step.instruction||'continue'}`);}
}
function guidanceError(error){window.DL_NATIVE_DIAGNOSTICS?.recordAppEvent?.('guidance-error',{code:String(error?.code||'unknown')});const message=error.code===1?'Location permission is blocked. Allow precise location before guidance.':error.code===3?'GPS timed out. Pull over safely and restore location service.':'GPS is unavailable. Pull over safely and restore location service.';guidanceWarning(message);mapMessage(message,'bad');speak(message);}
async function startGuidance(){
 if(checkingDeparture||state.watchId!==null)return;
 if(!updateReadiness()||!hasIndependentlyVerifiedGuidance(state.route)||!$('#route-confirmed').checked){setStatus('A fresh, independently checked route and parked review are required.','bad');return;}
 if(!navigator.geolocation){setStatus('This device does not provide live GPS.','bad');return;}
 if(state.route.profile?.permittedLoad){location.href='/permitted-loads';return;}
 const reviewed=state.route,button=$('#start-guidance'),prior=button.textContent;
 checkingDeparture=true;button.disabled=true;button.textContent='Confirming precise GPS…';
 try{
  const result=await confirmDeparture(reviewed,()=>state.route,()=>new Promise((resolve,reject)=>
   navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,maximumAge:0,timeout:15000})));
  if(reviewed!==state.route)return;
  document.dispatchEvent(new CustomEvent('routing-departure-preflight',{detail:result}));
  if(!result.ok){setStatus(result.message,'bad');mapMessage(result.message,'bad');return;}
  if(document.hidden||!updateReadiness()||!$('#route-confirmed').checked||button.dataset.safetyInterlock==='blocked'){
   setStatus('Confirm the current route while parked before starting.','bad');return;
  }
 }catch(error){
  if(reviewed===state.route)setStatus(error?.code===1?'Allow precise location before departure.':'Unable to confirm GPS. Wait for a fresh fix and try again.','bad');
  return;
 }finally{checkingDeparture=false;button.textContent=prior;updateReadiness();}
 clearTimeout(reviewTimer);
 state.guidanceFrozen=false;state.offRouteHits=0;state.lastSpokenStep=-1;state.lastPromptBand='';document.body.classList.add('drive-mode');$('#drive-hud').hidden=false;$('#route-review').hidden=true;mapMessage('');guidanceWarning('');void requestWakeLock();speak('Commercial truck guidance started. Posted signs and official restrictions control.');state.watchId=navigator.geolocation.watchPosition(updateGuidance,guidanceError,{enableHighAccuracy:true,maximumAge:1000,timeout:15000});window.DL_NATIVE_DIAGNOSTICS?.recordAppEvent?.('guidance-start',{code:'standard'});setTimeout(()=>state.map?.invalidateSize(),80);
}
function stopGuidance(message='Guidance stopped.'){
 window.DL_NATIVE_DIAGNOSTICS?.recordAppEvent?.('guidance-stop',{code:'standard'});if(state.watchId!==null&&navigator.geolocation)navigator.geolocation.clearWatch(state.watchId);state.watchId=null;if(state.wakeLock){state.wakeLock.release().catch(()=>{});state.wakeLock=null}window.DL_NATIVE?.cancelSpeech();if('speechSynthesis'in window)speechSynthesis.cancel();document.body.classList.remove('drive-mode');$('#drive-hud').hidden=true;guidanceWarning('');state.guidanceFrozen=false;state.offRouteHits=0;if(message){setStatus(message);refreshParkedReview();}setTimeout(()=>state.map?.invalidateSize(),80);
}

function useCurrentLocation(){
 if(!navigator.geolocation){setStatus('This browser does not provide location access.','bad');return;}
 setStatus('Requesting precise current location…');navigator.geolocation.getCurrentPosition(position=>{clearCalculatedRoute();state.originCoordinate={lat:position.coords.latitude,lng:position.coords.longitude,label:'Current GPS location'};$('#origin').value='Current GPS location';resetGatePins();setStatus(`Current location ready (GPS ±${Math.round(position.coords.accuracy)} m).`,'good');updateReadiness();if(state.map){state.map.setView([position.coords.latitude,position.coords.longitude],14);}},guidanceError,{enableHighAccuracy:true,maximumAge:5000,timeout:15000});
}
function updateNetwork(){const badge=$('#network-badge');if(navigator.onLine){badge.textContent='Online';badge.className='status-chip good';}else{badge.textContent='Offline · review only';badge.className='status-chip bad';mapMessage('Offline: new route calculation and live restriction checks are unavailable. Saved permit packets remain available.','bad');}}

function bind(){
 $('#route-form').addEventListener('submit',calculateRoute);$('#swap-stops').addEventListener('click',()=>{const origin=$('#origin').value;$('#origin').value=$('#destination').value;$('#destination').value=origin;state.originCoordinate=null;resetGatePins();clearCalculatedRoute({keepInputs:true});updateReadiness();});
 $('#use-location').addEventListener('click',useCurrentLocation);$('#origin').addEventListener('input',()=>{if($('#origin').value!=='Current GPS location')state.originCoordinate=null;clearCalculatedRoute({keepInputs:true});updateReadiness();});$('#destination').addEventListener('input',()=>{clearCalculatedRoute({keepInputs:true});updateReadiness();});
 resetGatePins();
 for(const input of [$('#origin'),$('#destination')])input.addEventListener('input',resetGatePins);
 $('#confirm-gate-pins').addEventListener('change',()=>{
  confirmedStops=$('#confirm-gate-pins').checked?gateKey():'';
  clearCalculatedRoute({keepInputs:true});
 });
 $('#profile-toggle').addEventListener('click',()=>{const editor=$('#profile-editor'),open=editor.hidden;editor.hidden=!open;$('#profile-toggle').setAttribute('aria-expanded',String(open));});$('#show-profile').addEventListener('click',()=>{$('#profile-editor').hidden=false;$('#profile-toggle').setAttribute('aria-expanded','true');$('#profile-toggle').scrollIntoView({behavior:'smooth'});});
 $('#vehicle-preset').addEventListener('change',event=>applyPreset(event.target.value));$('#hazmat-enabled').addEventListener('change',()=>{$('#hazmat-editor').hidden=!$('#hazmat-enabled').checked;updateProfileStatus();});
 for(const element of $$('#profile-editor input:not(#permitted-load),#profile-editor select,#avoid-tolls,#route-preference,#departure-time'))for(const event of['input','change'])element.addEventListener(event,()=>{clearCalculatedRoute({keepInputs:true});updateProfileStatus();});
 $('#check-addresses').addEventListener('change',()=>{clearCalculatedRoute({keepInputs:true});updateReadiness();});
 $('#permitted-load').addEventListener('change',()=>{clearCalculatedRoute({keepInputs:true});syncPermittedMode({announce:true});updateProfileStatus();});
 $('#save-profile').addEventListener('click',saveProfile);$('#clear-route').addEventListener('click',()=>clearCalculatedRoute({keepInputs:false}));$('#route-confirmed').addEventListener('change',updateReadiness);$('#start-guidance').addEventListener('click',startGuidance);$('#stop-guidance').addEventListener('click',()=>stopGuidance());$('#recenter').addEventListener('click',()=>{if(state.latestPosition&&state.map)state.map.setView([state.latestPosition.coords.latitude,state.latestPosition.coords.longitude],16);});$('#fit-route').addEventListener('click',()=>state.routeLine&&state.map?.fitBounds(state.routeLine.getBounds(),{padding:[35,35]}));
 window.addEventListener('online',updateNetwork);window.addEventListener('offline',updateNetwork);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&state.watchId===null)refreshParkedReview();if(document.visibilityState==='visible'&&state.watchId!==null&&!state.wakeLock)void requestWakeLock();});window.addEventListener('beforeunload',()=>stopGuidance(''));window.addEventListener('dl-native-pause',()=>{if(state.watchId!==null||document.body.classList.contains('drive-mode'))stopGuidance('Guidance paused while the app was hidden. Restart when safely in the foreground.');});window.addEventListener('dl-native-voice-unavailable',()=>guidanceWarning('Voice is unavailable. Stop safely before checking on-screen directions.'));
}

function boot(){
 loadProfile();initMap();bind();updateNetwork();void refreshRoutingPolicyStatus().then(health=>{
  if(supportsAddressAudit(health))$('#address-audit-option').hidden=false;
 });syncPermittedMode();updateReadiness();
 const now=new Date(Date.now()+15*60*1000);now.setMinutes(Math.ceil(now.getMinutes()/15)*15,0,0);$('#departure-time').value=formatLocalDateTimeInput(now);
}
boot();
