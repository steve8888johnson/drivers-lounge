import{distanceMeters}from'../src/assets/routing/core.mjs';
import{accessReview,approachGaps,candidateDiagnostics,compareCandidateZones,excludedPairGaps,persistentGaps}from'../src/assets/routing/candidate-diagnostics.mjs';
import{alternateLimit,calculateTruckRoute,providerSequenceFromOptions,resolveTruckStop}from'./truck-route.mjs';
import{applyRouteConsensus}from'../src/assets/routing/route-consensus.mjs';
import{applyRouteIntegrityAudit}from'../src/assets/routing/route-integrity.mjs';
import{applyRoutingPolicy,readRoutingPolicy}from'../src/assets/routing/routing-policy.mjs';
import{attachRouteSafetyRecord}from'../src/assets/routing/route-safety-record.mjs';

const send=(res,status,body)=>{res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');res.statusCode=status;res.end(JSON.stringify(body));};

async function readJsonBody(req,limit=16384){
 let body=req.body;if(body&&typeof body==='object')return body;let raw=typeof body==='string'?body:'';
 if(!raw){for await(const chunk of req){raw+=chunk;if(raw.length>limit)throw Object.assign(Error('Request too large.'),{statusCode:413});}}
 if(raw.length>limit)throw Object.assign(Error('Request too large.'),{statusCode:413});
 try{return JSON.parse(raw||'{}')}catch{throw Object.assign(Error('Send valid JSON.'),{statusCode:400});}
}

const providerSummary=provider=>({id:provider.id,label:provider.label});
const revision=()=>String(process.env.VERCEL_GIT_COMMIT_SHA||process.env.GITHUB_SHA||'unknown').slice(0,40);
async function finalize(result,input,policy,now){
 const policyResult=applyRoutingPolicy(result,input,policy);
 return attachRouteSafetyRecord(policyResult,input,policy,{now,revision:revision()});
}

// The independent geocoder never supplies a replacement pin. On explicit
// preview requests only, report aggregate differences without raw addresses.
async function addressCheck(input,primary,provider,resolve){
 const compare=async key=>{
  const value=input[key],first=primary[key];
  if(value&&typeof value==='object'&&('lat' in value||'lng' in value))return {status:'skipped'};
  const address=String(value?.address||value?.label||(typeof value==='string'?value:'')).trim();
  if(!address)return {status:'unavailable'};
  try{
   const other=await resolve({address},provider);
   const meters=distanceMeters([first.lat,first.lng],[other.lat,other.lng]);
   if(!Number.isFinite(meters))return {status:'unavailable'};
   const status=!Number.isFinite(other.confidence)||other.confidence<.7?'lowConfidence':
    !['Point Address','houseNumber'].includes(other.resultType)?'imprecise':'compared';
   return {status,meters:Math.round(meters),
    primaryType:String(first.resultType||'unknown').slice(0,40),secondaryType:String(other.resultType||'unknown').slice(0,40)};
  }catch{return {status:'unavailable'};}
 };
 const [origin,destination]=await Promise.all(['origin','destination'].map(compare));
 return {origin,destination};
}

// Both routing engines use the same pin. An independent address audit
// must still be able to veto a geometrically aligned pair on preview.
function applyAddressCheck(result,addresses){
 const holds={};
 for(const side of ['origin','destination']){
  const check=addresses[side];
  if(check.status==='skipped'||(check.status==='compared'&&check.meters<=500))continue;
  holds[side]=check.status==='compared'?{status:'separated',meters:check.meters}:{status:check.status};
 }
 if(!Object.keys(holds).length)return;
 const cross=result.crossCheck,route=result.route;
 const title='Confirm the '+Object.keys(holds).join(' and ')+' truck entrance with dispatch. The independent address check failed.';
 const notice={code:'truckAddressUnverified',title,severity:'critical',blocking:true};
 if(cross.status==='aligned'){
  route.notices=route.notices.filter(n=>n.code!=='providerRoutesAligned');
  cross.notice=notice;
  cross.reasons=[];
 }
 cross.addressHolds=holds;
 cross.flags=[...cross.flags,'address'];
 cross.reasons.push(title);
 cross.status='blocked';cross.confidence='blocked';cross.guidanceEligible=false;
 route.guidanceEligible=false;
 route.notices=[...route.notices,notice];
 route.criticalNotices=[...route.criticalNotices,notice];
}

export async function calculateConsensusTruckRoute(input,{calculator=calculateTruckRoute,geocoder=resolveTruckStop,providers=providerSequenceFromOptions(),policy=readRoutingPolicy(),now=new Date()}={}){
 if(!Array.isArray(providers)||!providers.length)throw Object.assign(Error('Commercial truck routing is not configured yet.'),{statusCode:503});
 const primaryProvider=providers[0],secondaryProvider=providers[1];
 const expanded=policy.environment==='preview'&&primaryProvider.id==='here'&&secondaryProvider?.id==='tomtom';
 if(policy.environment==='preview'&&input?.previewAddressAudit===true&&!expanded)
  throw Object.assign(Error('The requested address check requires both providers. Try again while parked.'),{statusCode:503});
 const {alternatives=[],...primaryCandidate}=await calculator(input,{providers:[primaryProvider],expanded,includeHereAlternatives:primaryProvider.id==='here'&&secondaryProvider?.id==='tomtom'});
 const primary=applyRouteIntegrityAudit(primaryCandidate);
 if(providers.length<2){
  const crossCheck={
   schema:'dl-route-consensus/v1',status:'single-provider',confidence:'unverified',checkedAt:new Date(now).toISOString(),
   providers:[primaryProvider.label],guidanceEligible:false,
   reasons:['Only one professional truck-routing provider is configured. This route has not been independently cross-checked.'],
   notice:{code:'singleProviderRoute',title:'Only one provider is available. This route is for parked review only.',severity:'critical',blocking:true},
   configuredProviders:providers.map(providerSummary)
  };
  const notices=[...(primary.route?.notices||[]),crossCheck.notice];
  return finalize({...primary,route:{...primary.route,notices,crossCheck,guidanceEligible:false,criticalNotices:[...(primary.route.criticalNotices||[]),crossCheck.notice]},crossCheck},input,policy,now);
 }
 const secondaryInput={...input,origin:{lat:primary.origin.lat,lng:primary.origin.lng,label:primary.origin.label},destination:{lat:primary.destination.lat,lng:primary.destination.lng,label:primary.destination.label}};
 let secondary,secondaryAlternatives;
 try{
  const {alternatives:other=[],...candidate}=await calculator(secondaryInput,{providers:[secondaryProvider],expanded,includeTomTomAlternatives:primaryProvider.id==='here'&&secondaryProvider.id==='tomtom'});
  secondary=applyRouteIntegrityAudit(candidate);
  secondaryAlternatives=other;
 }
 catch(error){
  const notice={code:'secondaryProviderUnavailable',title:`${secondaryProvider.label} could not independently verify this route. Guidance is blocked until the cross-check succeeds.`,severity:'critical',blocking:true};
  const notices=[...(primary.route?.notices||[]),notice],criticalNotices=[...(primary.route?.criticalNotices||[]),notice];
  const crossCheck={schema:'dl-route-consensus/v1',status:'blocked',confidence:'blocked',providers:[primaryProvider.label,secondaryProvider.label],guidanceEligible:false,reasons:[String(error?.message||'Secondary provider unavailable')],notice,secondaryError:String(error?.message||'Secondary provider unavailable'),configuredProviders:providers.map(providerSummary)};
  return finalize({...primary,route:{...primary.route,notices,criticalNotices,guidanceEligible:false,crossCheck},crossCheck},input,policy,now);
 }
 const comparisonOptions={primaryProvider:primaryProvider.label,secondaryProvider:secondaryProvider.label};
 let selected=primary,result=applyRouteConsensus(primary,secondary,comparisonOptions);
 // Keep a bounded decision trace without returning unused route geometry,
 // arbitrary provider messages, credentials or raw request data.
 const codes=candidate=>(candidate.route?.criticalNotices||[]).map(n=>n.code).filter(Boolean).slice(0,12);
 const evidence=(first,second,left,right,comparison)=>({
  ranks:[first,second],status:comparison?.status||'ineligible',
  primaryCodes:codes(left),secondaryCodes:codes(right),
  flags:comparison?.flags||[],metrics:comparison?.metrics
 });
 const pairEvidence=[evidence(1,1,primary,secondary,result.crossCheck)];
 const inspect=policy.environment==='preview'&&input?.previewDiagnostics===true;
 const audit=expanded&&input?.previewAddressAudit===true;
 const addresses=audit?await addressCheck(input,primary,secondaryProvider,geocoder):null;
 let diagnostics;
 if(result.crossCheck.status!=='aligned'&&primaryProvider.id==='here'&&secondaryProvider.id==='tomtom'){
  // Preserve the existing preference for pairs using TomTom's first result.
  const candidates=(first,others,provider)=>{
   const limit=alternateLimit(provider,expanded);
   return[{rank:1,result:first},...others.slice(0,limit)
    .filter(({rank})=>Number.isInteger(rank)&&rank>1&&rank<=limit+1).map(({rank,result})=>({rank,result:applyRouteIntegrityAudit(result)}))];
  };
  const here=candidates(primary,alternatives,'here'),tomtom=candidates(secondary,secondaryAlternatives,'tomtom');
  pairs:for(const right of tomtom){
   for(const left of here){
    if(left.rank===1&&right.rank===1)continue;
    if(!left.result.route?.guidanceEligible||!right.result.route?.guidanceEligible){
     pairEvidence.push(evidence(left.rank,right.rank,left.result,right.result));
     continue;
    }
    const compared=applyRouteConsensus(left.result,right.result,comparisonOptions);
    pairEvidence.push(evidence(left.rank,right.rank,left.result,right.result,compared.crossCheck));
    if(compared.crossCheck.status!=='aligned')continue;
    selected=left.result;
    secondary=right.result;
    result=compared;
    result.crossCheck.selectedPrimaryRank=left.rank;
    result.crossCheck.selectedSecondaryRank=right.rank;
    result.crossCheck.reasons.unshift('HERE candidate '+left.rank+' and TomTom candidate '+right.rank+' passed the independent cross-check.');
    break pairs;
   }
  }
  // Report repeated disagreements during ordinary preview review too.
  // This reuses the returned candidates without another provider request.
  if(policy.environment==='preview'&&result.crossCheck.status!=='aligned'){
   const zones=compareCandidateZones(here,tomtom,pairEvidence);
   result.crossCheck.persistentGaps=persistentGaps(zones);
   const excluded=excludedPairGaps(zones);
   if(excluded)result.crossCheck.excludedPairGaps=excluded;
   if(inspect){
    diagnostics=candidateDiagnostics(here,tomtom);
    diagnostics.approaches=zones;
   }
  }
 }
 if(addresses){
  if(inspect)diagnostics={...diagnostics,addresses};
  result.crossCheck.addressAudit=Object.fromEntries(Object.entries(addresses).map(([side,entry])=>
   [side,{status:entry.status,...(Number.isFinite(entry.meters)?{meters:entry.meters}:{})}]));
  applyAddressCheck(result,addresses);
 }
 if(result.crossCheck.status!=='aligned'){
  const hint=accessReview(selected,secondary);
  if(hint)result.crossCheck.accessReview=hint;
  // A small difference between stop coordinates can hide an entirely
  // different approach. Only report the two displayed routes, after all
  // alignment decisions. No discarded candidate coordinates leave here.
  if(result.crossCheck.flags?.some(flag=>['geometry','distance','time','roadNames','accessPoints','approach'].includes(flag))){
   const first=diagnostics?.approaches?.[0]||approachGaps(selected.route.geometry,secondary.route.geometry);
   result.crossCheck.approachGaps={origin:first.origin,destination:first.destination};
  }
 }
 if(diagnostics)result.previewDiagnostics=diagnostics;
 result.crossCheck.pairEvidence=pairEvidence;
 result.crossCheck.configuredProviders=providers.map(providerSummary);
 result.crossCheck.primaryIntegrity=selected.integrityAudit;
 result.crossCheck.secondaryIntegrity=secondary.integrityAudit;
 result.route={...(result.route||{}),crossCheck:result.crossCheck};
 return finalize(result,input,policy,now);
}

export default async function handler(req,res){
 if(req.method!=='POST'){res.setHeader('Allow','POST');return send(res,405,{error:'Use POST.'});}
 const origin=req.headers.origin,host=req.headers.host;let sameOrigin=false;try{sameOrigin=!origin||new URL(origin).host===host}catch{/* Reject malformed Origin. */}
 if(!sameOrigin)return send(res,403,{error:'Same-origin request required.'});
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return send(res,415,{error:'Send JSON.'});
 if(Number(req.headers['content-length']||0)>16384)return send(res,413,{error:'Request too large.'});
 try{return send(res,200,await calculateConsensusTruckRoute(await readJsonBody(req)))}
 catch(error){return send(res,Number(error?.statusCode)||503,{error:String(error?.message||'Unable to calculate independently checked truck route.')});}
}
