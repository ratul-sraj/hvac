const rate=document.querySelector('#rate');
function convert(){
  const tons=rate.valueAsNumber/12000;
  document.querySelector('output').value=Number.isFinite(tons)&&tons>=0
    ? `${tons.toFixed(3)} TR · ${(tons*3.51685).toFixed(2)} kW`
    : 'Enter a non-negative cooling rate.';
}
rate.addEventListener('input',convert);
convert();
