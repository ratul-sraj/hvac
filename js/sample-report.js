import {office} from './studio-core.js';
import {DEFAULT_PROJECT as design,calcProject} from './calc.js';

const {results,totals}=calcProject(office(),design);
document.querySelector('#summary').textContent =
  `Indoor ${design.inDb} °C · Margin ${design.safety}% · Total ${(totals.totalW/1000).toFixed(2)} kW / ${totals.tr.toFixed(2)} TR`;
const body=document.querySelector('tbody');
for(const {room,totalW,tr} of results){
  const row=body.insertRow();
  const name=document.createElement('th');
  name.scope='row';
  name.textContent=room.name;
  row.append(name);
  for(const value of [room.area,totalW/1000,tr])row.insertCell().textContent=value.toFixed(2);
}
