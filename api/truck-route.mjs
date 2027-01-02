import{normalizeHereRoute,toHereVehicleParams,validateTruckProfile}from'../src/assets/routing/core.mjs';
import{applyCommercialRouteAudit}from'../src/assets/routing/restrictions.mjs';
import{normalizeTomTomRoute,toTomTomVehicleParams}from'../src/assets/routing/tomtom.mjs';
import{applyResolvedStopAudit}from'../src/assets/routing/stop-quality.mjs';
import{selectHereRoutingCredential}from'../src/assets/routing/provider-readiness.mjs';

const send=(res,status,body)=>{res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');res.statusCode=status;res.end(JSON.stringify(body));};
// Positive evidence only. Do not assign NYC jurisdiction from a metro
// bounding box that also covers parts of New Jersey and Long Island.
function cityEvidence(address){
 const state=address?.stateCode||address?.countrySubdivision;
 const county=address?.county||address?.countrySecondarySubdivision;
 return /^(ny|new york)$/i.test(state)&&/^(bronx|kings|new york|queens|richmond)( county)?$/i.test(county)?{nycCounty:true}:{};
}
const validCoordinate=value=>(typeof value==='number'||(typeof value==='string'&&value.trim()!==''))&&Number.isFinite(Number(value))&&Math.abs(Number(value))<=180;
const envKey=(env,name)=>String(env[name]||'').trim();
const providerLabel=id=>id==='tomtom'?'TomTom Routing API v1':'HERE Routing API v8';
const makeProvider=(id,key)=>key?{id:id==='tomtom'?'tomtom':'here',key:String(key).trim(),label:providerLabel(id)}:null;
const retryableStatus=status=>[401,403,404,408,425,429].includes(Number(status))||Number(status)>=500;
const clientStatusForProvider=status=>Number(status)===429?429:retryableStatus(status)?503:422;
const providerError=(message,{statusCode=503,retryable=false,provider='',providerHttpStatus=0}={})=>Object.assign(Error(message),{statusCode,retryable,provider,providerHttpStatus});

export function providerSequenceFromOptions({provider,apiKey,providers}={},env=process.env){
 if(Array.isArray(providers))return providers.map(item=>makeProvider(item?.id,item?.key)).filter(Boolean);
 if(apiKey!==undefined){const selected=makeProvider(provider==='tomtom'?'tomtom':'here',apiKey);return selected?[selected]:[];}
 const hereKey=selectHereRoutingCredential(env),tomtomKey=envKey(env,'TRUCK_ROUTING_TOMTOM_API_KEY')||envKey(env,'TOMTOM_API_KEY');
 if(provider){const id=provider==='tomtom'?'tomtom':'here',selected=makeProvider(id,id==='tomtom'?tomtomKey:hereKey);return selected?[selected]:[];}
 const sequence=[];
 const here=makeProvider('here',hereKey);if(here)sequence.push(here);
 const tomtom=makeProvider('tomtom',tomtomKey);if(tomtom)sequence.push(tomtom);
 return sequence;
}

async function readJsonBody(req,limit=16384){
 let body=req.body;
 if(body&&typeof body==='object')return body;
 let raw=typeof body==='string'?body:'';
 if(!raw){for await(const chunk of req){raw+=chunk;if(raw.length>limit)throw Error('Request too large.')}}
 if(raw.length>limit)throw Error('Request too large.');
 return JSON.parse(raw||'{}');
}

async function fetchProvider(url,provider,fetcher,timeoutMs,headers){
 try{return await fetcher(url,{signal:AbortSignal.timeout(timeoutMs),headers});}
 catch(error){
  const timeout=error?.name==='TimeoutError'||error?.name==='AbortError';
  throw providerError(timeout?`${provider.label} timed out.`:`${provider.label} could not be reached.`,{statusCode:503,retryable:true,provider:provider.label});
 }
}

async function resolveHereStop(query,provider,fetcher){
 const url=new URL('https://geocode.search.hereapi.com/v1/geocode');
 url.searchParams.set('q',query);url.searchParams.set('limit','1');url.searchParams.set('lang','en-US');url.searchParams.set('in','countryCode:USA');url.searchParams.set('apiKey',provider.key);
 const response=await fetchProvider(url,provider,fetcher,12000,{Accept:'application/json','X-Request-ID':crypto.randomUUID()});
 if(!response.ok)throw providerError(response.status===429?'The commercial location service is busy. Wait and try again.':'The primary commercial location service could not resolve that stop.',{statusCode:clientStatusForProvider(response.status),retryable:retryableStatus(response.status),provider:provider.label,providerHttpStatus:response.status});
 const payload=await response.json(),item=payload?.items?.[0],position=item?.access?.[0]||item?.position;
 if(!position||!validCoordinate(position.lat)||!validCoordinate(position.lng))throw providerError(`Could not locate ${query}. Add a full address, city and state, or set the map pin.`,{statusCode:422,retryable:false,provider:provider.label});
 const confidence=Number(item?.scoring?.queryScore??item?.scoring?.fieldScore?.city??1);
 return{...cityEvidence(item.address),lat:Number(position.lat),lng:Number(position.lng),label:String(item.title||item.address?.label||query).slice(0,220),resultType:String(item.resultType||'address'),confidence:Number.isFinite(confidence)?confidence:1,id:String(item.id||'')};
}

async function resolveTomTomStop(query,provider,fetcher){
 const url=new URL(`https://api.tomtom.com/search/2/geocode/${encodeURIComponent(query)}.json`);
 url.searchParams.set('key',provider.key);url.searchParams.set('limit','1');url.searchParams.set('countrySet','US');url.searchParams.set('language','en-US');
 const response=await fetchProvider(url,provider,fetcher,12000,{Accept:'application/json','Tracking-ID':crypto.randomUUID()});
 if(!response.ok)throw providerError(response.status===429?'The commercial location service is busy. Wait and try again.':'The commercial location fallback could not resolve that stop.',{statusCode:clientStatusForProvider(response.status),retryable:retryableStatus(response.status),provider:provider.label,providerHttpStatus:response.status});
 const payload=await response.json(),item=payload?.results?.[0],position=item?.entryPoints?.[0]?.position||item?.position;
 if(!position||!validCoordinate(position.lat)||!validCoordinate(position.lon))throw providerError(`Could not locate ${query}. Add a full address, city and state, or set the map pin.`,{statusCode:422,retryable:false,provider:provider.label});
 const confidence=Number(item?.matchConfidence?.score??1);
 return{...cityEvidence(item.address),lat:Number(position.lat),lng:Number(position.lon),label:String(item.address?.freeformAddress||query).slice(0,220),resultType:String(item.type||'address'),confidence:Number.isFinite(confidence)?confidence:1,id:String(item.id||'')};
}

export async function resolveTruckStop(stop,providerOrKey,fetcher=fetch){
 if(stop&&validCoordinate(stop.lat)&&validCoordinate(stop.lng)&&Math.abs(Number(stop.lat))<=90)return{lat:Number(stop.lat),lng:Number(stop.lng),label:String(stop.label||`${stop.lat}, ${stop.lng}`).slice(0,180),resultType:'coordinate',confidence:1};
 if(stop&&typeof stop==='object'&&('lat'in stop||'lng'in stop))throw providerError('Enter valid latitude and longitude for the selected stop.',{statusCode:422,retryable:false});
 const query=String(stop?.address||stop?.label||stop||'').trim();
 if(query.length<3||query.length>300)throw providerError('Enter a more specific origin and destination.',{statusCode:422,retryable:false});
 const provider=typeof providerOrKey==='string'?makeProvider('here',providerOrKey):providerOrKey;
 if(!provider?.key)throw providerError('Commercial truck routing is not configured yet.',{statusCode:503,retryable:false});
 return provider.id==='tomtom'?resolveTomTomStop(query,provider,fetcher):resolveHereStop(query,provider,fetcher);
}

export function buildHereRouteURL({origin,destination,profile,departureTime},apiKey){
 const validation=validateTruckProfile(profile);if(!validation.ready)throw Error(validation.errors[0]);
 const url=new URL('https://router.hereapi.com/v8/routes');
 const params={
  transportMode:'truck',routingMode:validation.profile.routePreference,origin:`${origin.lat},${origin.lng}`,destination:`${destination.lat},${destination.lng}`,
  return:'polyline,summary,travelSummary,turnByTurnActions,incidents,truckRoadTypes,potentialTimeDependentViolations,noThroughRestrictions,routeLabels',
  spans:'truckAttributes,streetAttributes,maxSpeed,segmentRef,length,countryCode,truckRoadTypes,incidents,notices',
  units:'imperial',lang:'en-US',alternatives:'2',billingTag:'DLRT',apiKey
 };
 if(departureTime){const parsed=new Date(departureTime);if(!Number.isNaN(parsed.valueOf()))params.departureTime=parsed.toISOString();}
 for(const[key,value]of Object.entries(params))url.searchParams.set(key,String(value));
 for(const[key,value]of Object.entries(toHereVehicleParams(validation.profile)))url.searchParams.set(key,value);
 const avoid=['dirtRoad','uTurns'];if(validation.profile.avoidTolls)avoid.push('tollRoad');url.searchParams.set('avoid[features]',avoid.join(','));
 return url;
}

export function buildTomTomRouteURL({origin,destination,profile,departureTime},apiKey){
 const validation=validateTruckProfile(profile);if(!validation.ready)throw Error(validation.errors[0]);
 const vehicle=toTomTomVehicleParams(validation.profile);
 const url=new URL(`https://api.tomtom.com/routing/1/calculateRoute/${origin.lat},${origin.lng}:${destination.lat},${destination.lng}/json`);
 const params={
  key:apiKey,
  travelMode:'truck',
  routeType:validation.profile.routePreference==='short'?'shortest':'fastest',
  traffic:'true',
  routeRepresentation:'polyline',
  instructionsType:'text',
  instructionAnnouncementPoints:'all',
  instructionRoadShieldReferences:'all',
  language:'en-US',
  maxAlternatives:'0',
  report:'effectiveSettings'
 };
 if(departureTime){const parsed=new Date(departureTime);if(!Number.isNaN(parsed.valueOf()))params.departAt=parsed.toISOString();}
 for(const[key,value]of Object.entries(params))url.searchParams.set(key,String(value));
 for(const[key,value]of Object.entries(vehicle.params))url.searchParams.set(key,value);
 for(const type of vehicle.loadTypes)url.searchParams.append('vehicleLoadType',type);
 url.searchParams.append('avoid','unpavedRoads');url.searchParams.append('avoid','carpools');if(validation.profile.avoidTolls)url.searchParams.append('avoid','tollRoads');
 for(const type of['lanes','speedLimit','traffic','travelMode','carpool'])url.searchParams.append('sectionType',type);
 return url;
}

async function requestJson(url,provider,fetcher){
 const headers={Accept:'application/json'};
 if(provider.id==='here')headers['X-Request-ID']=crypto.randomUUID();else headers['Tracking-ID']=crypto.randomUUID();
 const response=await fetchProvider(url,provider,fetcher,25000,headers);
 let payload={};
 try{payload=await response.json();}
 catch{throw providerError(`${provider.label} returned an unreadable response.`,{statusCode:503,retryable:true,provider:provider.label,providerHttpStatus:response.status});}
 if(!response.ok){
  const detail=payload?.title||payload?.cause||payload?.error_description||payload?.detailedError?.message||payload?.error?.description||payload?.message;
  throw providerError(detail||'Commercial route calculation failed.',{statusCode:clientStatusForProvider(response.status),retryable:retryableStatus(response.status),provider:provider.label,providerHttpStatus:response.status});
 }
 return payload;
}

// Preview can inspect the full supported alternative set in one call per
// provider. Never use the client request body to choose these limits.
export const alternateLimit=(provider,expanded)=>expanded?(provider==='here'?6:5):2;

async function calculateWithProvider(input,validation,selected,fetcher,{includeHereAlternatives=false,includeTomTomAlternatives=false,expanded=false}={}){
 const limit=alternateLimit(selected.id,expanded);
 const[origin,destination]=await Promise.all([resolveTruckStop(input?.origin,selected,fetcher),resolveTruckStop(input?.destination,selected,fetcher)]);
 if(origin.lat===destination.lat&&origin.lng===destination.lng)throw providerError('Pickup and delivery point to the same location. Check both truck gates with dispatch.',{statusCode:422,retryable:false,provider:selected.label});
 if(origin.confidence<0.7||destination.confidence<0.7)throw providerError('One stop matched with low confidence. Add a full street address or confirm the map pin before routing.',{statusCode:422,retryable:false,provider:selected.label});
 if(selected.id==='tomtom'){
  const vehicle=toTomTomVehicleParams(validation.profile),url=buildTomTomRouteURL({origin,destination,profile:validation.profile,departureTime:input?.departureTime},selected.key);
  if(includeTomTomAlternatives)url.searchParams.set('maxAlternatives',String(limit));
  const payload=await requestJson(url,selected,fetcher);
  const candidate=index=>applyCommercialRouteAudit(normalizeTomTomRoute(payload,validation.profile,index),validation.profile,{origin,destination});
  const result={route:candidate(0),origin,destination,profileWarnings:[...validation.warnings,...vehicle.warnings]};
  if(!includeTomTomAlternatives)return result;
  const alternatives=[];
  for(let index=1;index<Math.min(payload.routes.length,limit+1);index++){
   try{alternatives.push({rank:index+1,route:candidate(index)});}catch{/* Skip unusable candidates. */}
  }
  return{...result,alternatives};
 }
 const url=buildHereRouteURL({origin,destination,profile:validation.profile,departureTime:input?.departureTime},selected.key);
 if(includeHereAlternatives)url.searchParams.set('alternatives',String(limit));
 const payload=await requestJson(url,selected,fetcher);
 const candidate=index=>applyCommercialRouteAudit(normalizeHereRoute(payload,validation.profile,index),validation.profile,{origin,destination});
 const result={route:candidate(0),origin,destination,profileWarnings:validation.warnings};
 if(includeHereAlternatives){
  const alternatives=[];
  // All candidates must come from the original response.
  for(let index=1;index<Math.min(payload.routes.length,limit+1);index++){
   try{alternatives.push({rank:index+1,route:candidate(index)});}catch{/* Malformed alternatives cannot enter the cross-check. */}
  }
  return{...result,alternatives};
 }
 return result;
}

export async function calculateTruckRoute(input,{fetcher=fetch,apiKey,provider,providers,includeHereAlternatives=false,includeTomTomAlternatives=false,expanded=false}={}){
 const validation=validateTruckProfile(input?.profile);if(!validation.ready)throw Object.assign(Error(validation.errors[0]),{statusCode:422,retryable:false});
 const sequence=providerSequenceFromOptions({provider,apiKey,providers});if(!sequence.length)throw Object.assign(Error('Commercial truck routing is not configured yet.'),{statusCode:503,retryable:false});
 const failures=[];
 for(let index=0;index<sequence.length;index++){
  const selected=sequence[index];
  try{
   const {alternatives,...result}=await calculateWithProvider(input,validation,selected,fetcher,{includeHereAlternatives,includeTomTomAlternatives,expanded});
   if(failures.length){
    const primary=failures.map(item=>item.provider).filter(Boolean).join(', ')||'Primary provider';
    result.profileWarnings.unshift(`${primary} was unavailable, so ${selected.label} produced this route candidate. Review all fallback limitations before guidance.`);
    result.route.providerFallback={used:true,failedProviders:failures.map(item=>({provider:item.provider,status:item.providerHttpStatus||0,reason:item.message})),selected:selected.label};
   }
   const audited=applyResolvedStopAudit(result);
   return alternatives?{...audited,alternatives:alternatives.map(({rank,route})=>({rank,result:applyResolvedStopAudit({...result,route})}))}:audited;
  }catch(error){
   const hasFallback=index<sequence.length-1;
   if(hasFallback&&error?.retryable===true){failures.push({provider:error.provider||selected.label,providerHttpStatus:error.providerHttpStatus||0,message:String(error.message||'Provider unavailable')});continue;}
   throw error;
  }
 }
 throw Object.assign(Error('All configured commercial routing providers are unavailable. No route was accepted.'),{statusCode:503,retryable:false});
}

export default async function handler(req,res){
 if(req.method!=='POST'){res.setHeader('Allow','POST');return send(res,405,{error:'Use POST.'});}
 const originHeader=req.headers.origin,host=req.headers.host;let sameOrigin=false;
 try{sameOrigin=!originHeader||new URL(originHeader).host===host}catch{/* Reject malformed origin. */}
 if(!sameOrigin)return send(res,403,{error:'Same-origin request required.'});
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return send(res,415,{error:'Send JSON.'});
 if(Number(req.headers['content-length']||0)>16384)return send(res,413,{error:'Request too large.'});
 try{return send(res,200,await calculateTruckRoute(await readJsonBody(req)))}
 catch(error){const message=error?.name==='TimeoutError'||error?.name==='AbortError'?'The commercial routing service timed out. No route was accepted.':String(error?.message||'Unable to calculate route.');return send(res,Number(error?.statusCode)||(/Unexpected token|JSON/.test(message)?400:422),{error:message});}
}
