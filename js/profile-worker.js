import {crossCheck,parseEpwHours} from './crosscheck.js';
import {DESIGN_DAY_EPW} from './weather.js';
self.onmessage=({data:{project,rooms,text}})=>{
  try{
    const {station,lat,rows}=parseEpwHours(text||DESIGN_DAY_EPW);
    if(rows.length!==24||!rows.every((r,i)=>r.hour===i+1&&r.month===rows[0].month&&r.day===rows[0].day&&Math.abs(r.db)<80&&r.dpt<80&&r.ghi<5000&&r.dni<5000&&r.dhi<5000))throw Error('Use one EPW day with 24 valid hourly records.');
    const profile=rows.map(r=>{
      const dayOfYear=[0,31,59,90,120,151,181,212,243,273,304,334][r.month-1]+r.day;
      const day={...r,lat,dayOfYear,hour:r.hour-1,station};
      return {hour:r.hour,tr:crossCheck(rooms,project,day,{airFromFile:true}).totals.xTr};
    });
    postMessage({station,date:rows[0].day+'/'+rows[0].month,profile});
  }catch(e){postMessage({error:e.message})}
}
