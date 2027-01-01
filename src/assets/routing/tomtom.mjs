import{distanceMeters,nearestGeometryDistance,normalizeTruckProfile,poundsToKilograms,validateTruckProfile}from'./core.mjs';

const finite=(value,fallback=0)=>{const number=Number(value);return Number.isFinite(number)?number:fallback};
const positive=(value,fallback=0)=>Math.max(0,finite(value,fallback));
const integer=(value,fallback=0)=>Math.round(positive(value,fallback));
const round=(value,places=2)=>{const factor=10**places;return Math.round(finite(value)*factor)/factor};
const inchesToMeters=inches=>round(positive(inches)*0.0254,2);
const feetToMeters=feet=>round(positive(feet)*0.3048,2);

const TOMTOM_HAZMAT=Object.freeze({
 explosive:'USHazmatClass1',
 gas:'USHazmatClass2',
 flammable:'USHazmatClass3',
 combustible:'USHazmatClass3',
 organic:'USHazmatClass5',
 poison:'USHazmatClass6',
 poisonousInhalation:'USHazmatClass6',
 radioActive:'USHazmatClass7',
 corrosive:'USHazmatClass8',
 harmfulToWater:'USHazmatClass9',
 other:'USHazmatClass9'
});

export function toTomTomVehicleParams(profileInput={}){
 const{profile,errors}=validateTruckProfile(profileInput);if(errors.length)throw new Error(errors[0]);
 const physicalAxleWeights=[
  profile.singleAxleGroupLb,
  profile.tandemAxleGroupLb?profile.tandemAxleGroupLb/2:0,
  profile.tripleAxleGroupLb?profile.tripleAxleGroupLb/3:0
 ].filter(Boolean);
 const heaviestAxleLb=physicalAxleWeights.length?Math.max(...physicalAxleWeights):0;
 const params={
  vehicleWeight:String(poundsToKilograms(profile.currentWeightLb)),
  vehicleNumberOfAxles:String(profile.axleCount),
  vehicleLength:String(feetToMeters(profile.overallLengthFt)),
  vehicleWidth:String(inchesToMeters(profile.widthInches)),
  vehicleHeight:String(inchesToMeters(profile.heightInches)),
  vehicleCommercial:'true'
 };
 if(heaviestAxleLb)params.vehicleAxleWeight=String(poundsToKilograms(heaviestAxleLb));
 if(profile.tunnelCategory)params.vehicleAdrTunnelRestrictionCode=profile.tunnelCategory;
 const loadTypes=[...new Set(profile.hazmatCategories.map(category=>TOMTOM_HAZMAT[category]).filter(Boolean))];
 const warnings=[
  'TomTom fallback receives total weight, axle count, a derived heaviest physical-axle load, and overall dimensions; it does not receive HERE-style axle-group or trailer-detail fields.'
 ];
 if(profile.trailerCount||profile.trailerLengthFt)warnings.push('Trailer restrictions are represented through overall vehicle length and weight in the fallback provider, not separate trailer fields.');
 if(profile.hazmatCategories.length)warnings.push('Legacy generic hazmat selections are mapped to U.S. Hazmat classes for fallback routing. Confirm the exact DOT class before departure.');
 return{profile,params,loadTypes,warnings};
}

const coordinateOf=point=>{
 const lat=finite(point?.latitude??point?.lat,NaN),lng=finite(point?.longitude??point?.lon??point?.lng,NaN);
 return Number.isFinite(lat)&&Number.isFinite(lng)?[lat,lng]:null;
};
const pointIndexFor=(instruction,geometry)=>{
 const value=instruction?.pointIndex;
 const explicit=(typeof value==='number'||(typeof value==='string'&&value.trim()!==''))?Number(value):NaN;
 if(Number.isInteger(explicit)&&explicit>=0&&explicit<geometry.length)return explicit;
 const coordinate=coordinateOf(instruction?.point);if(!coordinate)return 0;
 const nearest=nearestGeometryDistance(coordinate,geometry);
 return Number.isFinite(nearest?.index)?nearest.index:0;
};
const notice=(code,title,severity='info')=>({code,title,severity});

// The request mode alone does not establish the mode used for each leg.
// https://developer.tomtom.com/routing-api/documentation/tomtom-maps/calculate-route
// The two endpoint indices enclose edges. Adjacent sections share a point.
function truckCoverage(sections,geometry,settings){
 const lastIndex=geometry.length-1;
 const types=name=>sections.filter(s=>String(s?.sectionType||'').toUpperCase()===name);
 const modes=types('TRAVEL_MODE');
 const nonTruck=modes.filter(s=>String(s.travelMode||'').toLowerCase()!=='truck').length;
 const carpool=types('CARPOOL').length;
 let end=0,invalid=false;
 for(const {startPointIndex:a,endPointIndex:b} of [...modes].sort((a,b)=>a.startPointIndex-b.startPointIndex)){
  if(!Number.isInteger(a)||!Number.isInteger(b)||a!==end||a<0||b<=a||b>lastIndex){invalid=true;break;}
  end=b;
 }
 const modeConflict=Array.isArray(settings)&&settings.some(s=>s?.key==='travelMode'&&String(s.value).toLowerCase()!=='truck');
 const complete=!invalid&&end===lastIndex;
 // Localize the hold along the polyline. Straight-line distance would
 // mislabel a later loop past the origin as a departure restriction.
 // Never return a rejected candidate's path, index or directions.
 const gaps=[],zones=new Set();
 if(complete&&nonTruck){
  const chain=[0];
  for(let i=1;i<geometry.length;i++)chain.push(chain[i-1]+distanceMeters(geometry[i-1],geometry[i]));
  const total=chain[lastIndex];
  if(Number.isFinite(total)&&total>0){
   for(const section of modes){
    if(String(section.travelMode||'').toLowerCase()==='truck')continue;
    const start=chain[section.startPointIndex],finish=chain[section.endPointIndex];
    if(start<2000)zones.add('origin');
    if(finish>2000&&start<total-2000&&total>4000)zones.add('middle');
    if(total-finish<2000)zones.add('destination');
    if(gaps.length<8)gaps.push({
     fromStartMeters:Math.round(start),fromEndMeters:Math.round(total-finish),
     lengthMeters:Math.round(finish-start),
     touchesStart:section.startPointIndex===0,touchesEnd:section.endPointIndex===lastIndex
    });
   }
  }
 }
 return {sections:modes.length,nonTruck,complete,modeConflict,carpool,
  ...(gaps.length?{zones:[...zones],gaps}:{}),
  confirmed:complete&&!nonTruck&&!modeConflict};
}

export function normalizeTomTomRoute(payload,profileInput={},index=0){
 const route=payload?.routes?.[index];if(!route)throw new Error('The commercial routing fallback returned no route.');
 const geometry=[];
 for(const leg of route.legs||[]){
  const points=(leg.points||[]).map(coordinateOf).filter(Boolean);
  if(geometry.length&&points.length&&geometry.at(-1)[0]===points[0][0]&&geometry.at(-1)[1]===points[0][1])points.shift();
  geometry.push(...points);
 }
 if(geometry.length<2)throw new Error('The fallback provider route has no usable geometry.');
 const summary=route.summary||{},instructions=route.guidance?.instructions||[],steps=[];
 for(let index=0;index<instructions.length;index++){
  const item=instructions[index],next=instructions[index+1],geometryIndex=pointIndexFor(item,geometry);
  const routeOffset=positive(item.routeOffsetInMeters),nextOffset=positive(next?.routeOffsetInMeters,routeOffset);
  const travelTime=positive(item.travelTimeInSeconds),nextTime=positive(next?.travelTimeInSeconds,travelTime);
  const coordinate=coordinateOf(item.point)||geometry[geometryIndex]||geometry.at(-1);
  steps.push({
   action:String(item.maneuver||item.instructionType||'continue').toLowerCase(),
   instruction:String(item.message||item.combinedMessage||item.maneuver||'Continue'),
   direction:String(item.maneuver||''),
   roadNumbers:Array.isArray(item.roadNumbers)?item.roadNumbers.filter(value=>typeof value==='string').slice(0,6):[],
   ...(item.signpostText&&!item.street?{signOnly:true}:{}),
   road:String(item.street||item.signpostText||(Array.isArray(item.roadNumbers)?item.roadNumbers:[]).join(' / ')||''),
   lengthMeters:Math.max(0,nextOffset-routeOffset),
   durationSeconds:Math.max(0,nextTime-travelTime),
   coordinate,
   geometryIndex,
   announcements:{
    early:item.earlyWarningAnnouncement||null,
    main:item.mainAnnouncement||null,
    confirmation:item.confirmationAnnouncement||null
   }
  });
 }
 const notices=[];
 const coverage=truckCoverage(route.sections||[],geometry,payload.report?.effectiveSettings);
 if(!coverage.complete||coverage.modeConflict)notices.push(notice('truckModeUnconfirmed',
  'TomTom could not confirm truck routing over the full path. Recalculate while parked.','critical'));
 if(coverage.carpool)notices.push(notice('carpoolEligibilityUnverified',
  'TomTom reports a carpool-only section. This truck profile cannot establish access.','critical'));
 if(steps.some(step=>step.action==='make_uturn'))notices.push(notice('violatedAvoidUTurns','TomTom returned a U-turn maneuver. Guidance is blocked until a route without the maneuver is independently verified.','critical'));
 for(const section of route.sections||[]){
  const sectionType=String(section.sectionType||'').toUpperCase();
  const travelMode=String(section.travelMode||'').toLowerCase();
  const mismatch=sectionType==='PEDESTRIAN'||((sectionType==='TRAVEL_MODE'||travelMode)&&travelMode!=='truck');
  if(mismatch&&!notices.some(n=>n.code==='nonTruckSection'))notices.push(notice('nonTruckSection','The fallback route contains a section not confirmed for truck travel.','critical'));
 }
 if(!instructions.length)notices.push(notice('missingGuidance','The fallback provider returned route geometry without turn-by-turn guidance.','critical'));
 const criticalNotices=notices.filter(item=>item.severity==='critical');
 const speedLimits=(route.sections||[]).filter(section=>String(section.sectionType||'').toUpperCase()==='SPEED_LIMIT').map(section=>({
  startPointIndex:integer(section.startPointIndex),
  endPointIndex:integer(section.endPointIndex),
  maxSpeedLimitInKmh:positive(section.maxSpeedLimitInKmh)
 }));
 const laneGuidance=(route.sections||[]).filter(section=>String(section.sectionType||'').toUpperCase()==='LANES').map(section=>({
  startPointIndex:integer(section.startPointIndex),
  endPointIndex:integer(section.endPointIndex),
  lanes:Array.isArray(section.lanes)?section.lanes:[],
  laneSeparators:Array.isArray(section.laneSeparators)?section.laneSeparators:[]
 }));
 return{
  schema:'dl-commercial-route/v1',
  provider:'TomTom Routing API v1',
  truckCoverage:coverage,
  providerRouteId:'',
  routeClass:'commercial-restriction-aware-fallback',
  calculatedAt:new Date().toISOString(),
  profile:normalizeTruckProfile(profileInput),
  distanceMeters:Math.round(positive(summary.lengthInMeters)),
  durationSeconds:Math.round(positive(summary.travelTimeInSeconds)),
  baseDurationSeconds:Math.round(Math.max(0,positive(summary.travelTimeInSeconds)-positive(summary.trafficDelayInSeconds))),
  geometry,
  steps,
  notices,
  criticalNotices,
  speedLimits,
  laneGuidance,
  guidanceEligible:criticalNotices.length===0&&steps.length>0
 };
}
