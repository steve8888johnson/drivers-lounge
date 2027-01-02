const SELECTION_KEYS=['selectedLat','selectedLng','selectedLabel','selectedType','selectedPrecise','selectedConfidence','selectedId'];

const finite=value=>{const number=Number(value);return Number.isFinite(number)?number:null};
const clean=value=>String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();

// Treat pasted decimal coordinates as pins, never as address searches.
// Require enough precision to distinguish truck gates and keep signs/order.
export function looksLikePin(value){
 const text=String(value??'').trim();
 return /^[+\-−]?\d{1,3}\.\d+\s*(?:[,;]|\s|$)/.test(text)||
  /^[+\-−]?\d{1,3}\s*[,;]\s*[+\-−]?\d+(?:\.\d+)?$/.test(text);
}
export function gatePin(value){
 const label=String(value??'').trim();
 if(!looksLikePin(label))return null;
 const match=/^([+-]?\d{1,2}\.\d{4,9})\s*,\s*([+-]?\d{1,3}\.\d{4,9})$/.exec(label);
 if(!match||Math.abs(Number(match[1]))>90||Math.abs(Number(match[2]))>180)
  throw Error('Use latitude, longitude in decimal degrees with at least four decimal places each. Check the signs and order.');
 return {lat:Number(match[1]),lng:Number(match[2]),label};
}

export function selectedStopFromInput(input){
 if(!input)return null;
 const label=clean(input.value),selectedLabel=clean(input.dataset?.selectedLabel);
 if(!label||label!==selectedLabel||String(input.dataset?.selectedPrecise)!=='true')return null;
 const lat=finite(input.dataset?.selectedLat),lng=finite(input.dataset?.selectedLng);
 if(lat===null||lng===null||Math.abs(lat)>90||Math.abs(lng)>180)return null;
 const confidence=Math.max(0,Math.min(1,Number(input.dataset?.selectedConfidence??1)||0));
 return{
  lat,lng,label,
  resultType:clean(input.dataset?.selectedType)||'coordinate',
  confidence,
  id:clean(input.dataset?.selectedId)
 };
}

export function clearSelectedStop(input){
 if(!input?.dataset)return;
 for(const key of SELECTION_KEYS)delete input.dataset[key];
}

export function writeSelectedStop(input,selection){
 clearSelectedStop(input);if(!input||!selection)return;
 input.dataset.selectedLat=String(selection.lat);
 input.dataset.selectedLng=String(selection.lng);
 input.dataset.selectedLabel=clean(selection.label);
 input.dataset.selectedType=clean(selection.resultType||'coordinate');
 input.dataset.selectedPrecise=String(selection.precise!==false);
 input.dataset.selectedConfidence=String(selection.confidence??1);
 if(selection.id)input.dataset.selectedId=clean(selection.id);
}

export function transformTruckRouteRequest(body,{originInput,destinationInput,gatePinsConfirmed=false}={}){
 const request=body&&typeof body==='object'?structuredClone(body):{};
 const origin=selectedStopFromInput(originInput),destination=selectedStopFromInput(destinationInput);
 for(const [side,input,selected] of [['origin',originInput,origin],['destination',destinationInput,destination]]){
  const pin=gatePin(input?.value);
  if(pin&&gatePinsConfirmed!==true)throw Error('Check the gate coordinates with dispatch and confirm them before calculating.');
  if(pin||selected)request[side]=pin||selected;
 }
 const a=request.origin,b=request.destination;
 if(Number.isFinite(a?.lat)&&Number.isFinite(a?.lng)&&a.lat===b?.lat&&a.lng===b?.lng)
  throw Error('Pickup and delivery point to the same location. Check both truck gates with dispatch.');
 return request;
}

function routeRequestUrl(input){
 try{
  const value=typeof input==='string'||input instanceof URL?String(input):String(input?.url||'');
  return new URL(value,globalThis.location?.origin||'https://drivers-lounge.invalid');
 }catch{return null;}
}

export function consensusRequestTarget(input,url=routeRequestUrl(input)){
 if(url?.pathname!=='/api/truck-route')return input;
 const target=new URL(url);target.pathname='/api/truck-route-consensus';
 if(typeof input==='string')return input.startsWith('/')?`${target.pathname}${target.search}`:target.toString();
 if(typeof URL!=='undefined'&&input instanceof URL)return target;
 if(typeof Request!=='undefined'&&input instanceof Request)return new Request(target.toString(),input);
 return input;
}

export function dispatchRouteResponse(root,payload){
 const view=root?.defaultView||globalThis,EventCtor=view?.CustomEvent||globalThis.CustomEvent;
 if(!root?.dispatchEvent||typeof EventCtor!=='function'||!payload||typeof payload!=='object')return false;
 root.dispatchEvent(new EventCtor('routing-route-response',{detail:payload}));return true;
}

export function installRouteStopRequestAdapter({root=globalThis.document,scope=globalThis}={}){
 if(!root||typeof scope.fetch!=='function'||scope.__dlRouteStopAdapterInstalled)return false;
 const nativeFetch=scope.fetch.bind(scope);scope.__dlRouteStopAdapterInstalled=true;
 scope.fetch=(input,init={})=>{
  const url=routeRequestUrl(input),method=String(init?.method||input?.method||'GET').toUpperCase();let target=input,isRouteRequest=false;
  if(url?.pathname==='/api/truck-route'&&method==='POST'&&typeof init?.body==='string'){
   isRouteRequest=true;target=consensusRequestTarget(input,url);
   try{
    const parsed=JSON.parse(init.body),originInput=root.getElementById('origin'),destinationInput=root.getElementById('destination');
    if([originInput,destinationInput].some(input=>looksLikePin(input?.value))){
     // Legacy fetch requests cannot establish confirmation for a new pin.
     return Promise.reject(Error('Confirm the gate pin in the route planner before calculating.'));
    }
    init={...init,body:JSON.stringify(transformTruckRouteRequest(parsed,{originInput,destinationInput}))};
   }catch(error){
    if(!(error instanceof SyntaxError))return Promise.reject(error);
    // The route endpoint performs its own JSON validation.
   }
  }
  const request=nativeFetch(target,init);
  if(!isRouteRequest)return request;
  return request.then(response=>{
   if(response?.ok&&typeof response.clone==='function')response.clone().json().then(payload=>dispatchRouteResponse(root,payload)).catch(()=>{});
   return response;
  });
 };
 return true;
}

export function installStopSwapAdapter({root=globalThis.document}={}){
 const button=root?.getElementById('swap-stops'),origin=root?.getElementById('origin'),destination=root?.getElementById('destination');
 if(!button||!origin||!destination||button.dataset.stopSwapAdapter==='true')return false;
 button.dataset.stopSwapAdapter='true';
 button.addEventListener('click',()=>{
  const originSelection=selectedStopFromInput(origin),destinationSelection=selectedStopFromInput(destination);
  queueMicrotask(()=>{
   if(destinationSelection&&clean(origin.value)===destinationSelection.label)writeSelectedStop(origin,destinationSelection);else clearSelectedStop(origin);
   if(originSelection&&clean(destination.value)===originSelection.label)writeSelectedStop(destination,originSelection);else clearSelectedStop(destination);
  });
 });
 return true;
}

export function installRouteStopAdapters(options={}){
 return{
  request:installRouteStopRequestAdapter(options),
  swap:installStopSwapAdapter(options)
 };
}

if(typeof window!=='undefined'&&typeof document!=='undefined'){
 const attach=()=>installRouteStopAdapters();
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',attach,{once:true});else attach();
}
