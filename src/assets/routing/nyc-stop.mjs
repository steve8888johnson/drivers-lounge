import boroughs from './nyc-boundaries.mjs';

// An edge counts as inside for review. Keep the original precision of the
// pin so rounding cannot move it across a street or to a different stop.
function contains(ring,x,y){
 let inside=false;
 for(let i=1;i<ring.length;i++){
  const [ax,ay]=ring[i-1],[bx,by]=ring[i];
  if((x-ax)*(by-ay)===(y-ay)*(bx-ax)&&x>=Math.min(ax,bx)&&x<=Math.max(ax,bx)&&y>=Math.min(ay,by)&&y<=Math.max(ay,by))return true;
  if((ay>y)!==(by>y)&&x<ax+(bx-ax)*(y-ay)/(by-ay))inside=!inside;
 }
 return inside;
}

export function boroughAt(lat,lng){
 if(!Number.isFinite(lat)||!Number.isFinite(lng)||lat<40.47||lat>40.95||lng< -74.30||lng> -73.65)return null;
 const x=lng*1e6,y=lat*1e6;
 for(const {name,polygons} of boroughs){
  for(const [outer,...holes] of polygons){
   if(contains(outer,x,y)&&!holes.some(hole=>contains(hole,x,y)))return name;
  }
 }
 return null;
}
