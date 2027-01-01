import{nearestGeometryDistance}from'./core.mjs';

import{hasIndependentlyVerifiedGuidance}from'./ui-core.mjs';

export function evaluateDeparturePosition(position,route,{maxAccuracyMeters=75,minimumCorridorMeters=120}={}){
 const latitude=Number(position?.coords?.latitude),longitude=Number(position?.coords?.longitude),accuracy=Number(position?.coords?.accuracy),timestamp=position?.timestamp;
 if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return{ok:false,code:'invalidPosition',message:'GPS returned an invalid position. Guidance was not started.'};
 if(!Number.isFinite(accuracy)||accuracy<=0||accuracy>maxAccuracyMeters)return{ok:false,code:'weakAccuracy',message:`Precise GPS is required before departure. Current accuracy is ${Number.isFinite(accuracy)?`±${Math.round(accuracy)} m`:'unknown'}.`};
 if(!Number.isFinite(timestamp)||timestamp>Date.now()||Date.now()-timestamp>15000)return{ok:false,code:'stalePosition',message:'The available GPS fix is stale. Wait for a fresh precise position before departure.'};
 if(!Array.isArray(route?.geometry)||route.geometry.length<2)return{ok:false,code:'missingRoute',message:'The reviewed route geometry is unavailable. Calculate and review a fresh route.'};
 const nearest=nearestGeometryDistance([latitude,longitude],route.geometry);if(!Number.isFinite(nearest?.distance))return{ok:false,code:'unmatchedRoute',message:'Your GPS position could not be compared with the reviewed route.'};
 const corridor=Math.max(minimumCorridorMeters,accuracy*2.5);
 if(nearest.distance>corridor)return{ok:false,code:'outsideRouteCorridor',message:`You are about ${Math.round(nearest.distance)} m from the reviewed truck route. Move to the confirmed route or recalculate while parked; no automatic connector or detour was created.`,distanceMeters:nearest.distance,corridorMeters:corridor,geometryIndex:nearest.index};
 return{ok:true,code:'ready',message:`Precise GPS confirmed within ${Math.round(nearest.distance)} m of the reviewed route.`,distanceMeters:nearest.distance,corridorMeters:corridor,geometryIndex:nearest.index,accuracyMeters:accuracy};
}

// Compare the fix to the route reviewed in this tab, even when another tab
// has saved a different candidate or the GPS request is still pending.
export async function confirmDeparture(route,getCurrentRoute,readPosition){
 const fix=await readPosition();
 if(route!==getCurrentRoute()||!hasIndependentlyVerifiedGuidance(route)){
  return{ok:false,code:'reviewChanged',message:'Route verification changed or expired. Review a fresh route while parked.'};
 }
 return evaluateDeparturePosition(fix,route);
}
