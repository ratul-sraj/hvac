import {calcRoom,DEFAULT_PROJECT} from './calc.js';

// Synthetic term checks. Known internal gains at specified density and occupancy.
// The envelope and infiltration are zero. Outdoor-air volume is checked separately.
export const references=[
  // setting, space, m², people, W/m² light, W/m² equipment, sensible W, latent W, OA L/s
  ['Villa','living',36,4,8,8,856,180,20.8],
  ['Office','office',60,6,10,15,1950,330,33],
  ['Retail','retail',120,20,20,5,4500,1100,148],
  ['Hotel','bedroom',28,2,6,5,448,70,13.4],
  ['Classroom','classroom',64,32,10,5,3200,1440,198.4],
  ['Ward','hospital',32,4,10,10,920,180,48]
];
export function checkReferences(){
  return references.map(([name,type,area,people,light,equip,w,latent,air])=>{
    const r=calcRoom({name,type,area,people,light,equip,roof:false,extWall:0,glass:0,partition:0},
      {...DEFAULT_PROJECT,safety:0,infilAch:0});
    const expected=[w,latent,air],measured=[r.rsh,r.rlh,r.oaLs];
    return {name,area,people,light,equip,expected,measured,
      pass:expected.every((v,i)=>Math.abs(measured[i]-v)<.001)};
  });
}
