// Download the NYC Department of City Planning borough boundaries (water included)
// from https://data.cityofnewyork.us/resource/wh2p-dxnf.geojson then run
// node scripts/generate-nyc-boundaries.mjs <path-to-downloaded-geojson>
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {features}=JSON.parse(readFileSync(process.argv[2],'utf8'));
const names=['Manhattan','Bronx','Brooklyn','Queens','Staten Island'];
assert.equal(features.length,names.length);
const boroughs=names.map(name=>{
 const feature=features.find(f=>f.properties.boroname===name);
 assert.equal(feature?.geometry.type,'MultiPolygon');
 assert.ok(feature.geometry.coordinates.length);
 const polygons=feature.geometry.coordinates.map(polygon=>{
  assert.ok(polygon.length);
  return polygon.map(ring=>{
   assert.ok(ring.length>=4);
   assert.deepEqual(ring[0],ring.at(-1));
   return ring.map(([x,y])=>{
    assert.ok(Number.isFinite(x)&&Number.isFinite(y)&&x>=-74.30&&x<=-73.65&&y>=40.47&&y<=40.95);
    return [Math.round(x*1e6),Math.round(y*1e6)];
   });
  });
 });
 return {name,polygons};
});
const data=JSON.stringify(boroughs).replace(/(\[-?\d+,\d+\],){5}/g,'$&\n');
writeFileSync(new URL('../src/assets/routing/nyc-boundaries.mjs',import.meta.url),
 '// NYC Department of City Planning, borough boundaries including water. Longitude and latitude in microdegrees.\n'+
 '// https://data.cityofnewyork.us/resource/wh2p-dxnf.geojson • Generated with scripts/generate-nyc-boundaries.mjs\n'+
 'export default '+data+';\n');
