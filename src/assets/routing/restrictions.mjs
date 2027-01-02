import {boroughAt} from './nyc-stop.mjs';
const AUDIT_VERSION='2027-01-02.1';
const NYC_BOUNDS={south:40.47,west:-74.30,north:40.95,east:-73.65};
const BOSTON_BOUNDS={south:42.24,west:-71.24,north:42.45,east:-70.95};
const BALTIMORE_BOUNDS={south:39.14,west:-76.82,north:39.42,east:-76.42};

const SOURCES=Object.freeze({
  grb:{agency:'George R. Brown Convention Center',title:'Exhibitor guidelines for freight and frontage access',url:'https://www.grbhouston.com/exhibitors/exhibitor-guidelines/',verified:'2027-01-02'},
  kbh:{agency:'Kay Bailey Hutchison Convention Center Dallas',title:'Dock and marshaling instructions',url:'https://www.dallasconventioncenter.com/exhibitors/exhibitors-faqs',verified:'2027-01-02'},
  gwcc:{agency:'Georgia World Congress Center Authority',title:'Event planning guide, marshaling yard',url:'https://www.gwcca.org/wp-content/uploads/2025/06/GWCCA-Planning-Guide-1.24.25.pdf#page=44',verified:'2027-01-02'},
  scc:{agency:'Savannah Convention Center',title:'Service contractor guidelines, loading docks and marshaling',url:'https://www.savconventioncenter.com/wp-content/uploads/2025/06/SCC-Service-Contractor-Guidelines-2025.pdf#page=14',verified:'2027-01-02'},
  florida4:{agency:'Florida Department of Transportation',title:'Vehicles allowed on I-4 Express',url:'https://i4express.com/do-you-know-what-vehicles-are-allowed-in-i-4-express/',verified:'2027-01-01'},
  florida95:{agency:'Florida 95 Express',title:'Truck restrictions on 95 Express',url:'https://95express.com/faqs/',verified:'2027-01-01'},
  pulaski:{agency:'New Jersey Department of Transportation',title:'US 1 and 9 restricted access',url:'https://www.nj.gov/transportation/refdata/traffic_orders/access/rt1_9.shtm',verified:'2027-01-01'},
  nycBoundaries:{agency:'NYC Department of City Planning',title:'Borough boundaries including water',url:'https://data.cityofnewyork.us/City-Government/Borough-Boundaries/wh2p-dxnf',verified:'2027-01-01'},
  whiteHouse:{agency:'National Park Service',title:'White House access and circulation',url:'https://parkplanning.nps.gov/showFile.cfm?projectID=133780&sfid=823750#page=28',verified:'2027-01-01'},
  whiteHouseAuthority:{agency:'U.S. Government Publishing Office',title:'31 CFR Part 413, White House vehicle access',url:'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol2/xhtml/CFR-2025-title31-vol2-part413.html',verified:'2027-01-01'},
  nycSize:{agency:'New York City Department of Transportation',title:'Size and Weight Restrictions',url:'https://www.nyc.gov/html/dot/html/motorist/sizewt.shtml',verified:'2027-01-01'},
  nyc:{agency:'New York City Department of Transportation',title:'Parkway Truck Restrictions',url:'https://www.nyc.gov/html/dot/html/motorist/parkway-restrictions.shtml',verified:'2026-10-18'},
  boston:{agency:'Massachusetts Department of Conservation and Recreation',title:'Storrowing public-awareness guidance',url:'https://www.mass.gov/news/dcr-launches-annual-storrowing-public-awareness-campaign-ahead-of-move-in-day-in-greater-boston',verified:'2026-10-18'},
  baltimore:{agency:'Maryland Transportation Authority',title:'Harbor Crossings hazardous-material and vehicle restrictions',url:'https://mdta.maryland.gov/HarborCrossings',verified:'2026-10-18'},
  nationalCapital:{agency:'U.S. National Park Service',title:'Commercial Vehicle Use and Parkway Restrictions',url:'https://www.nps.gov/gwmp/planyourvisit/vehicles.htm',verified:'2026-10-18'},
  baltimoreWashington:{agency:'U.S. National Park Service',title:'Baltimore-Washington Parkway Safety and Commercial Vehicle Prohibition',url:'https://www.nps.gov/bawa/planyourvisit/safety.htm',verified:'2027-01-01'},
  parkwayJurisdiction:{agency:'Federal Highway Administration',title:'Baltimore-Washington Parkway jurisdiction, section 2.2',url:'https://highways.dot.gov/sites/fhwa.dot.gov/files/docs/federal-lands/programs/federal-lands-planning-program/8451/bwp-full-report.pdf#page=30',verified:'2027-01-01'},
  paTurnpike:{agency:'Pennsylvania Turnpike Commission',title:'Hazardous Materials Tunnel Restrictions',url:'https://www.paturnpike.com/commercial/permits-restrictions/hazardous-materials-(placarded-loads)',verified:'2026-10-18'}
});

const finite=(value,fallback=0)=>{const number=Number(value);return Number.isFinite(number)?number:fallback};
const positive=(value,fallback=0)=>Math.max(0,finite(value,fallback));
const fold=value=>String(value||'').toLowerCase().replace(/&/g,' and ').replace(/[.'’`-]/g,' ').replace(/\s+/g,' ').trim();
// Normalize complete abbreviations only for restriction checks. Do not
// use this function to increase the cross-provider road overlap score.
export function restrictionRoadName(value){
 return fold(String(value||'').replace(/_/g,' '))
  .replace(/\bpkwy\b/g,'parkway')
  .replace(/\btunl\b/g,'tunnel')
  .replace(/\bdr\b/g,'drive')
  .replace(/\brd\b/g,'road')
  .replace(/\bf d r\b/g,'fdr')
  .replace(/\binterstate (?:highway )?895\b/g,'i 895')
  .replace(/\bi895\b/g,'i 895');
}
const contains=(value,needles)=>needles.some(needle=>value.includes(needle));
const pointInBounds=(point,bounds)=>Array.isArray(point)&&point.length>=2&&finite(point[0],NaN)>=bounds.south&&finite(point[0],NaN)<=bounds.north&&finite(point[1],NaN)>=bounds.west&&finite(point[1],NaN)<=bounds.east;
const routeEnters=(route,bounds)=>Array.isArray(route?.geometry)&&route.geometry.some(point=>pointInBounds(point,bounds));
const criticalNotice=(code,title,sourceId,road)=>({code,title,severity:'critical',blocking:true,sourceId,road});
const warningNotice=(code,title,sourceId='')=>({code,title,severity:'warning',blocking:false,sourceId});

const NYC_ABSOLUTE=[
  'belt parkway','f d r drive','fdr drive','franklin d roosevelt drive','henry hudson parkway','cross island parkway',
  'jackie robinson parkway','bronx river parkway','hutchinson river parkway','mosholu parkway','pelham parkway',
  'ocean parkway','korean war veterans parkway','korean war veterans memorial parkway','harlem river drive'
];
const BOSTON_RIVER_ROADS=['storrow drive','storrow dr','soldiers field road','soldiers field rd','memorial drive','memorial dr'];
const BALTIMORE_TUNNELS=['fort mchenry tunnel','baltimore harbor tunnel','harbor tunnel thruway'];
const I895=['i 895','interstate 895'];
const NATIONAL_CAPITAL_PARKWAYS=[
  'george washington memorial parkway','george washington parkway','george washington pkwy','clara barton parkway','clara barton pkwy',
  'spout run parkway','spout run pkwy','east boulevard drive','west boulevard drive','crest lane'
];
const BALTIMORE_WASHINGTON_PARKWAY=['baltimore washington parkway','baltimore washington pkwy'];
const PA_TURNPIKE_TUNNELS=[
  'allegheny mountain tunnel','tuscarora mountain tunnel','kittatinny mountain tunnel','blue mountain tunnel','lehigh tunnel','lehigh tunnels'
];

function namedRoadCoverage(route){
  const steps=Array.isArray(route?.steps)?route.steps:[];
  const routeDistance=positive(route?.distanceMeters);
  let total=0,named=0,namedSteps=0;
  for(const step of steps){
    const length=positive(step?.lengthMeters);total+=length;
    if(fold(step?.road)){named+=length;namedSteps++;}
  }
  const denominator=routeDistance||total;
  if(denominator>0&&total>0)return Math.max(0,Math.min(1,named/denominator));
  return steps.length?namedSteps/steps.length:0;
}

function uniqueMatches(matches){
  const seen=new Set();return matches.filter(match=>{const key=`${match.code}|${match.road}`;if(seen.has(key))return false;seen.add(key);return true;});
}

// The local-stop check does not determine eligibility for a through
// movement or a designated airport exception. A label may add a review
// requirement, but it can never certify access or cancel a restriction.
function identifiedCityStop(stop){
 if(!pointInBounds([stop?.lat,stop?.lng],NYC_BOUNDS))return false;
 if(stop?.nycCounty===true||boroughAt(Number(stop.lat),Number(stop.lng)))return true;
 return /(?:^|,\s*)(?:the bronx|bronx|queens|manhattan|brooklyn|staten island|new york(?: city)?|jamaica|maspeth),?\s+(?:ny|new york)\b/i.test(String(stop?.label||''));
}
// Disambiguate the named streets geographically. The rectangle itself
// never establishes a closure, a public entrance or an authorized route.
const ORLANDO_I4_AREA={south:28.40,north:28.76,west:-81.51,east:-81.28};
const MIAMI_95_AREA={south:25.75,north:26.42,west:-80.29,east:-80.04};
const PULASKI_AREA={south:40.68,north:40.76,west:-74.21,east:-74.04};
const WHITE_HOUSE_AREA={south:38.893,north:38.902,west:-77.043,east:-77.031};
const executiveAvenue=road=>/^(?:e|east|w|west) executive (?:ave|avenue)(?: n ?w)?$/.test(fold(road));
function executiveStop(stop){
 if(!pointInBounds([stop?.lat,stop?.lng],WHITE_HOUSE_AREA))return false;
 const address=fold(String(stop.label||'').split(',')[0]);
 return executiveAvenue(address)||/^1600 pennsylvania (?:ave|avenue)(?: n ?w)?$/.test(address);
}
function accessNotice(road){
 return criticalNotice('whiteHouseAccessUnverified','Public vehicle access is restricted at the White House. Obtain an authorized stop and access instructions before recalculating.','whiteHouse',road);
}
// Require the published street address AND local coordinates. This is a
// stop review, never a ban on driving along a nearby road. These bounds
// disambiguate a venue, not a gate or the limits of a legal restriction.
const venueChecks=[
 {area:{south:29.747,north:29.758,west:-95.365,east:-95.350},
  address:/^1001 avenida de las americas$/,
  notice:criticalNotice('houstonDockUnverified','The George R. Brown Convention Center prohibits loading or unloading on its Avenida de las Americas frontage. Confirm the designated freight dock and access instructions.','grb','')},
 {area:{south:32.768,north:32.781,west:-96.812,east:-96.792},
  address:/^650 (?:south|s) griffin (?:st|street)$/,
  notice:warningNotice('dallasDockReview','Confirm the Canton Gate assignment and event marshaling plan with the Dallas organizer.','kbh')},
 {area:{south:33.750,north:33.770,west:-84.411,east:-84.390},
  address:/^285 andrew young (?:international|intl) (?:blvd|boulevard)(?: n ?w)?$/,
  notice:warningNotice('atlantaDockReview','Confirm the GWCC building, dock, truck exit and whether the event uses the Ivan Allen Jr Boulevard marshaling yard.','gwcc')},
 {area:{south:32.080,north:32.093,west:-81.095,east:-81.078},
  address:/^1 international (?:drive|dr)$/,
  notice:warningNotice('savannahDockReview','Confirm the assigned Savannah North or South dock, bay and any offsite staging instructions.','scc')}
];
function venueNotices(stops,roles){
 const notices=[];
 for(const {area,address,notice} of venueChecks){
  const stopRoles=roles.filter(side=>{
   const stop=stops[side];
   return pointInBounds([stop?.lat,stop?.lng],area)&&address.test(fold(String(stop.label||'').split(',')[0]));
  });
  if(stopRoles.length)notices.push({...notice,stopRoles});
 }
 return notices;
}
export function auditCommercialRoute(route,profile={},stops={}){
  const inNYC=routeEnters(route,NYC_BOUNDS),inBoston=routeEnters(route,BOSTON_BOUNDS),inBaltimore=routeEnters(route,BALTIMORE_BOUNDS);
  const coverageRegionSources=[];if(inNYC)coverageRegionSources.push('nyc');if(inBoston)coverageRegionSources.push('boston');if(inBaltimore)coverageRegionSources.push('baltimore');
  const matches=[];
  for(const step of route?.steps||[]){
    const roadRaw=String(step?.road||'').trim(),road=restrictionRoadName(roadRaw);if(!road)continue;
    const before=matches.length;
    const at=Number.isInteger(step.geometryIndex)?route.geometry?.[step.geometryIndex]:step.coordinate;
    // Apply only to the named roadway at this maneuver. A sign, a US-1
    // truck route or the adjacent I-95 general lanes are different evidence.
    if(!step.signOnly&&pointInBounds(at,PULASKI_AREA)&&/^(?:general |casimir )?pulaski (?:skyway|skwy|skywy)(?: (?:n|s|north|south|nb|sb))?$/.test(road))
      matches.push(criticalNotice('pulaskiTruckRestriction','Truck access is restricted on the Pulaski Skyway. Verify a different truck route with NJDOT.','pulaski',roadRaw));
    if(!step.signOnly&&pointInBounds(at,ORLANDO_I4_AREA)&&(positive(profile.axleCount)>=3||positive(profile.trailerCount)>0)&&
     /^(?:i|interstate(?: highway)?) ?4 (?:[ew] )?express(?: toll)?(?: lanes?)?(?: (?:e|w|east|west|eb|wb|eastbound|westbound))?$/.test(road))
      matches.push(criticalNotice('florida4TruckRestriction','I-4 Express in Orlando excludes vehicles with three or more axles and vehicles towing trailers. Verify the permitted truck corridor.','florida4',roadRaw));
    if(!step.signOnly&&pointInBounds(at,MIAMI_95_AREA)&&(positive(profile.axleCount)>=3||positive(profile.trailerCount)>0)&&
     /^(?:(?:i|interstate(?: highway)?) ?)?95 (?:[ns] )?express(?: toll)?(?: lanes?)?(?: (?:n|s|north|south|nb|sb))?$/.test(road))
      matches.push(criticalNotice('florida95TruckRestriction','South Florida 95 Express lanes restrict trucks with three or more axles and trailers. Confirm an eligible route.','florida95',roadRaw));
    if(!step.signOnly&&executiveAvenue(road)&&Number.isInteger(step.geometryIndex)&&pointInBounds(route.geometry?.[step.geometryIndex],WHITE_HOUSE_AREA))
      matches.push(accessNotice(roadRaw));
    if(inNYC&&contains(road,NYC_ABSOLUTE))matches.push(criticalNotice('officialCommercialRoadProhibition',`Independent audit matched a New York City roadway that prohibits commercial vehicles: ${roadRaw}.`,'nyc',roadRaw));
    if(inNYC&&road.includes('grand central parkway'))matches.push(criticalNotice('officialCommercialRoadProhibition',`Grand Central Parkway has a narrow single-unit exception that this route candidate cannot prove. Guidance is blocked pending manual segment verification: ${roadRaw}.`,'nyc',roadRaw));
    if(inBoston&&contains(road,BOSTON_RIVER_ROADS))matches.push(criticalNotice('officialLowClearanceTruckProhibition',`Independent audit matched a Boston river road restricted to cars because of low clearances: ${roadRaw}.`,'boston',roadRaw));
    if(inBaltimore&&contains(road,BALTIMORE_TUNNELS)&&Array.isArray(profile?.hazmatCategories)&&profile.hazmatCategories.length)matches.push(criticalNotice('officialHazmatTunnelProhibition',`Independent audit matched a Baltimore harbor tunnel while hazardous materials are selected: ${roadRaw}.`,'baltimore',roadRaw));
    const i895Restricted=positive(profile?.widthInches)>96||positive(profile?.heightInches)>162||positive(profile?.trailerCount)>1||Boolean(profile?.hazmatCategories?.length);
    if(inBaltimore&&i895Restricted&&(contains(road,BALTIMORE_TUNNELS)||contains(road,I895)))matches.push(criticalNotice('officialBaltimoreTunnelVehicleRestriction',`Independent audit cannot clear this vehicle for the I-895 Baltimore Harbor Tunnel corridor: ${roadRaw}.`,'baltimore',roadRaw));
    if(contains(road,NATIONAL_CAPITAL_PARKWAYS))matches.push(criticalNotice('officialNationalParkCommercialVehicleRestriction',`Independent audit matched a National Park Service park road where commercial vehicles are restricted and generally require a special-use permit: ${roadRaw}. Standard truck guidance is blocked; use another route or an issued permit workflow.`,'nationalCapital',roadRaw));
    // A label can cover both jurisdictions. Keep the hold even when the
    // maneuver is north of MD 175 or only references an exit sign.
    if(contains(road,BALTIMORE_WASHINGTON_PARKWAY))matches.push(criticalNotice('officialCommercialRoadProhibition','The National Park Service prohibits commercial vehicles on its section of the Baltimore-Washington Parkway. The road name alone cannot identify the segment. Verify the exact roadway and authority before recalculating.','baltimoreWashington',roadRaw));
    if(contains(road,PA_TURNPIKE_TUNNELS)&&Array.isArray(profile?.hazmatCategories)&&profile.hazmatCategories.length)matches.push(criticalNotice('officialHazmatTunnelClassificationRequired',`Independent audit matched a Pennsylvania Turnpike tunnel while hazardous materials are selected: ${roadRaw}. The standard profile does not capture the exact class/division, placard and bulk-packaging details required to clear the tunnel. Guidance is blocked pending the structured Hazmat route-plan review.`,'paTurnpike',roadRaw));
    if(Number.isInteger(step.geometryIndex)&&step.geometryIndex>=0&&step.geometryIndex<route.geometry?.length){
      for(let index=before;index<matches.length;index++)matches[index].geometryIndex=step.geometryIndex;
    }
  }
  const roles=['origin','destination'];
  matches.push(...venueNotices(stops,roles));
  const restrictedStops=roles.filter(side=>executiveStop(stops[side]));
  if(restrictedStops.length&&!matches.some(n=>n.code==='whiteHouseAccessUnverified'))matches.push(accessNotice(''));
  for(const match of matches.filter(n=>n.code==='whiteHouseAccessUnverified'))match.stopRoles=restrictedStops;
  const cityStops=positive(profile.trailerLengthFt)>=53?roles.filter(side=>identifiedCityStop(stops[side])):[];
  if(cityStops.length){
    matches.push({stopRoles:cityStops,...criticalNotice('nycTrailerAccessUnverified','A New York City stop needs route-specific review for this trailer length. Confirm the designated corridor, local access and any applicable exception or permit with NYC DOT.','nycSize','')});
  }
  const unique=uniqueMatches(matches),coverage=namedRoadCoverage(route),notices=[...unique];
  if(coverageRegionSources.length&&coverage<0.5)notices.push(criticalNotice('independentAuditCoverageInsufficient',`Only ${Math.round(coverage*100)}% of the route distance had named-road guidance inside a high-risk audit region. The independent road check is incomplete, so guidance is blocked.`,'',''));
  else if(coverageRegionSources.length&&coverage<0.8)notices.push(warningNotice('independentAuditCoverageLimited',`Independent official-road audit coverage is limited to approximately ${Math.round(coverage*100)}% of route distance. Review every unnamed segment while parked.`));
  const critical=notices.filter(item=>item.severity==='critical');
  const sourceIds=[...new Set([...coverageRegionSources,...unique.map(item=>item.sourceId).filter(Boolean)])];
  if(cityStops.some(side=>boroughAt(Number(stops[side].lat),Number(stops[side].lng))))sourceIds.push('nycBoundaries');
  if(sourceIds.includes('whiteHouse'))sourceIds.push('whiteHouseAuthority');
  if(sourceIds.includes('baltimoreWashington'))sourceIds.push('parkwayJurisdiction');
  return{
    version:AUDIT_VERSION,
    checkedAt:new Date().toISOString(),
    status:critical.length?'blocked':coverageRegionSources.length&&coverage<0.8?'review':'clear',
    namedRoadCoveragePct:Math.round(coverage*100),
    regions:{newYorkCity:inNYC,boston:inBoston,baltimore:inBaltimore},
    sources:sourceIds.map(id=>({id,...SOURCES[id]})),
    matchedRules:unique,
    notices,
    criticalNotices:critical
  };
}

export function applyCommercialRouteAudit(route,profile={},stops={}){
  const audit=auditCommercialRoute(route,profile,stops),notices=[...(route?.notices||[]),...audit.notices];
  const criticalNotices=notices.filter(item=>item.severity==='critical'||item.blocking===true);
  return{
    ...route,
    notices,
    criticalNotices,
    independentAudit:audit,
    guidanceEligible:Boolean(route?.guidanceEligible)&&criticalNotices.length===0
  };
}

export const officialRestrictionSources=SOURCES;
