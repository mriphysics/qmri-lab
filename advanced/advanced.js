const $ = id => document.getElementById(id);
const tbody = $('scans');
const status = $('status');
const diagnostics = $('diagnostics');
const results = $('results');
let worker = null;
let timer;
let acquisition;
let voxel;
let feedback=status;
let draggedRow;

const duration = seconds => seconds < 60 ? seconds.toFixed(2)+' s' :
  Math.floor(seconds/60)+' min '+(seconds%60).toFixed(2)+' s';
const format = (x, digits=2) => Number.isFinite(x) ? x.toFixed(digits) : '—';
const table = (headers, rows) => '<table><thead><tr>'+headers.map(x=>'<th scope="col">'+x+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
const badge = pass => '<span class="'+(pass?'pass':'fail')+'">'+(pass?'Pass':'Revise')+'</span>';

function readPlan() {
  return Array.from(tbody.rows, row => {
    const sequence=row.querySelector('select').value;
    const [ti,tr,te,nsa]=Array.from(row.querySelectorAll('input'),input=>input.valueAsNumber);
    return {sequence,ti:sequence==='ir'?ti:0,tr,te,nsa};
  });
}

function checkPlan(plan) {
  if (!plan.length) throw new Error('Add at least one scan to inspect the signals.');
  plan.forEach(({ti,tr,te,nsa},i)=>{
    if (![ti,tr,te].every(Number.isFinite) || te<5 || te>500 || tr<te || tr>10000 || ti<0 || ti>tr-te) {
      throw new Error('Row '+(i+1)+' has invalid timings. Check TI, TR and TE against the ranges below the scan list.');
    }
    if (!Number.isInteger(nsa) || nsa<1 || nsa>64) {
      throw new Error('Row '+(i+1)+' needs an NSA whole number from 1 to 64.');
    }
  });
}

function updateControls() {
  const busy=Boolean(worker);
  document.querySelectorAll('.challenge-workspace :is(input, select, textarea, button)').forEach(el=>{el.disabled=busy;});
  tbody.querySelectorAll('tr').forEach(row=>{
    row.querySelector('input').disabled=busy || row.querySelector('select').value==='se';
  });
  $('add').disabled=busy || tbody.rows.length>=12;
  $('stop').disabled=!busy;
  $('score').disabled=busy;
  $('acquire').disabled=busy || !tbody.rows.length;
  $('fit-voxel').disabled=busy;
}

function protocolChanged() {
  Array.from(tbody.rows).forEach((row,i)=>{
    const handle=row.cells[0].firstElementChild;
    handle.textContent='⋮⋮ '+(i+1);
    handle.setAttribute('aria-label','Move scan '+(i+1));
  });
  const plan=readPlan();
  const validTime=plan.every(({tr,nsa})=>Number.isFinite(tr) && tr>0 && Number.isInteger(nsa) && nsa>=1 && nsa<=64);
  $('time').textContent=validTime ? duration(plan.reduce((total,{tr,nsa})=>total+tr*nsa,0)*.064) : '—';
  acquisition=null;
  $('acquisition').hidden=true;
  $('acquisition-status').textContent=plan.length?'Generate images for this scan list.':'Add scans to generate the weighted images.';
  modelChanged();
}

function modelChanged() {
  $('reference').textContent=referenceInstructions;
  results.replaceChildren();
  diagnostics.replaceChildren();
  $('fit-status').textContent='';
  if (!worker) status.textContent='';
  updateControls();
}

function addScan() {
  if (tbody.rows.length>=12) return;
  const previous=tbody.rows[tbody.rows.length-1];
  const row=tbody.insertRow();
  row.innerHTML='<th scope="row"><button type="button" class="scan-handle" draggable="true"></button></th><td><select aria-label="Sequence"><option value="se">Spin echo</option><option value="ir">Inversion recovery</option></select></td>'+
    '<td><input aria-label="TI in ms" type="number" value="500" min="0" step="any"></td>'+
    '<td><input aria-label="TR in ms" type="number" value="2000" min="5" max="10000" step="any"></td>'+
    '<td><input aria-label="TE in ms" type="number" value="15" min="5" max="500" step="any"></td>'+
    '<td><input aria-label="NSA (number of signal averages)" type="number" value="1" min="1" max="64" step="1"></td>'+
    '<td><button type="button">Remove scan</button></td>';
  if (previous) {
    const source=previous.querySelectorAll('select, input');
    row.querySelectorAll('select, input').forEach((field,index)=>{field.value=source[index].value;});
  }
  const handle=row.cells[0].firstElementChild;
  handle.addEventListener('dragstart',event=>{
    draggedRow=row;
    event.dataTransfer.setData('text/plain',String(row.sectionRowIndex));
    event.dataTransfer.effectAllowed='move';
  });
  handle.addEventListener('dragend',()=>{draggedRow=null;});
  handle.addEventListener('keydown',event=>{
    if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const target=event.key==='ArrowUp'?row.previousElementSibling:row.nextElementSibling;
    if (target) moveScan(row,target);
    handle.focus();
  });
  row.addEventListener('dragover',event=>{if (draggedRow && !worker) event.preventDefault();});
  row.addEventListener('drop',event=>{
    if (!draggedRow || worker) return;
    event.preventDefault();
    moveScan(draggedRow,row);
    draggedRow=null;
  });
  row.lastElementChild.firstElementChild.addEventListener('click',()=>{
    row.remove();
    protocolChanged();
  });
  protocolChanged();
  row.querySelector('select').focus();
}

function moveScan(row,target) {
  if (row===target) return;
  tbody.insertBefore(row,row.sectionRowIndex<target.sectionRowIndex?target.nextElementSibling:target);
  protocolChanged();
}

const magnitude = value => Array.isArray(value)?Math.hypot(...value):Math.abs(value);
const displayValue = value => Array.isArray(value)?
  format(value[0],4)+(value[1]<0?' − ':' + ')+format(Math.abs(value[1]),4)+'i':format(value,4);
const selectedSignals = () => acquisition.images.map(({re,im})=>[re[voxel],im[voxel]]);

function paintImage() {
  const {images,width,height,peak}=acquisition;
  const canvas=$('scan-image'), context=canvas.getContext('2d');
  const frame=document.createElement('canvas');
  frame.width=width;
  frame.height=height;
  const pixels=frame.getContext('2d'), image=pixels.createImageData(width,height);
  const {re,im}=images[Number($('image-scan').value)];
  const mode=$('image-component').value;
  re.forEach((value,i)=>{
    const signal=mode==='imag'?im[i]:value;
    const grey=mode==='magnitude'?255*Math.hypot(value,im[i])/peak:128+127*signal/peak;
    image.data.set([grey,grey,grey,255],i*4);
  });
  pixels.putImageData(image,0,0);
  context.imageSmoothingEnabled=false;
  context.drawImage(frame,0,0,canvas.width,canvas.height);
  context.strokeStyle='#ff694f';
  context.lineWidth=2;
  const dx=canvas.width/width, dy=canvas.height/height;
  context.strokeRect(voxel%width*dx-2,Math.floor(voxel/width)*dy-2,dx+4,dy+4);
}

function inspectVoxel() {
  const {width}=acquisition;
  paintImage();
  const values=selectedSignals().map(magnitude);
  $('measured').innerHTML='<h3>Signal magnitude</h3><p>Voxel ('+(voxel%width+1)+', '+(Math.floor(voxel/width)+1)+')</p>'+
    '<canvas width="520" height="200" role="img" aria-label="Magnitude by scan: '+
    values.map((value,index)=>(index+1)+' equals '+format(value,4)).join(', ')+'"></canvas>';
  const ctx=$('measured').querySelector('canvas').getContext('2d');
  const peak=Math.max(.001,...values)*1.1;
  const x=i=>50+(i+.5)*450/values.length;
  const y=value=>164-130*value/peak;
  ctx.fillStyle='#f3f6f7';ctx.fillRect(0,0,520,200);
  ctx.font='13px Arial';
  for (let tick=0;tick<=4;tick++) {
    const value=peak*tick/4;
    ctx.strokeStyle='#cfdbdf';ctx.beginPath();ctx.moveTo(50,y(value));ctx.lineTo(500,y(value));ctx.stroke();
    ctx.fillStyle='#102b46';ctx.fillText(format(value,2),10,y(value)+4);
  }
  ctx.strokeStyle='#087e7a';ctx.beginPath();
  values.forEach((value,i)=>i?ctx.lineTo(x(i),y(value)):ctx.moveTo(x(i),y(value)));
  ctx.stroke();
  values.forEach((value,i)=>{
    ctx.fillStyle='#087e7a';ctx.beginPath();ctx.arc(x(i),y(value),4,0,Math.PI*2);ctx.fill();
    ctx.fillStyle='#102b46';ctx.textAlign='center';ctx.fillText(i+1,x(i),184);
  });
  diagnostics.replaceChildren();
}

function showAcquisition(value) {
  const peak=Math.max(.001,...value.images.map(({re,im})=>Math.max(...re.map((r,i)=>Math.hypot(r,im[i])))));
  acquisition={...value,peak};
  $('image-scan').replaceChildren(...value.images.map((_,i)=>new Option('Scan '+(i+1),i)));
  $('sample').replaceChildren(...value.sampleVoxels.map((_,i)=>new Option('Sample '+(i+1),i)),
    new Option('Selected on image','custom'));
  $('sample').value='0';
  $('image-scan').value='0';
  voxel=value.sampleVoxels[0];
  $('acquisition').hidden=false;
  inspectVoxel();
}

function showVoxel(data) {
  const plotMagnitudes=['complex','mixed'].includes(data.component);
  const residuals=data.signals.map((y,i)=>{
    const p=data.predicted[i];
    if (data.components[i]!=='complex') return y-p;
    return [(Array.isArray(y)?y[0]:y)-(Array.isArray(p)?p[0]:p),(y[1]??0)-(p[1]??0)];
  });
  const measured=plotMagnitudes?data.signals.map(magnitude):data.signals;
  const predicted=plotMagnitudes?data.predicted.map(magnitude):data.predicted;
  const plotResiduals=plotMagnitudes?residuals.map(magnitude):residuals;
  const relaxation=['t1','t2'].map(key=>key.toUpperCase()+' '+(data[key]===null?'not estimated':format(data[key],1)+' ms'));
  diagnostics.innerHTML='<h3>Example voxel</h3><p>'+relaxation.join(' · ')+' · '+
    data.constants.map(c=>c.name+' = '+format(c.value,4)).join(' · ')+' · Signal RMSE '+format(data.rmse,5)+
    (data.component==='mixed'?'':' · R² '+format(data.rSquared,4))+
    (plotMagnitudes?'. The plot shows signal and residual magnitudes. The table shows the fitted component for each scan.':'. Teal circles show measured signals and red squares show predictions. The lower panel shows residuals.')+'</p>'+
    '<canvas width="650" height="270" role="img" aria-label="Measured and predicted signal and residuals by scan row"></canvas>'+
    table(['Scan','Component','Measured','Predicted','Residual'],data.signals.map((y,i)=>
      [i+1,data.components[i],displayValue(y),displayValue(data.predicted[i]),displayValue(residuals[i])]))+
    '<h3>Fit sensitivity</h3><p>Hold one relaxation time 20% above or below its fitted value and refit the remaining unknowns. Compare the new RMSE with the original. A similar RMSE means the data give little reason to prefer one value over the other. Tests outside the search bounds are omitted.</p>'+
    table(['Fixed parameter','Change','Fixed value (ms)','Refitted RMSE'],
      data.sensitivity.map(row=>[row.parameter,(row.change>0?'+':'')+format(row.change,0)+'%',
        format(row.fixed,1),format(row.rmse,5)]));
  const ctx=diagnostics.querySelector('canvas').getContext('2d');
  const low=Math.min(0,...measured,...predicted), high=Math.max(0,...measured,...predicted);
  const residualScale=Math.max(1e-6,...plotResiduals.map(Math.abs));
  const x=i=>44+(i+.5)*590/data.signals.length;
  const y=value=>135-(value-low)/(high-low||1)*105;
  ctx.fillStyle='#f3f6f7';ctx.fillRect(0,0,650,270);
  ctx.strokeStyle='#83949e';ctx.beginPath();ctx.moveTo(40,y(0));ctx.lineTo(635,y(0));ctx.moveTo(40,207);ctx.lineTo(635,207);ctx.stroke();
  ctx.font='14px Arial';ctx.fillStyle='#102b46';ctx.fillText('Signal',12,20);ctx.fillText('Residual',12,162);
  measured.forEach((value,i)=>{
    ctx.fillStyle='#bd3223';ctx.fillRect(x(i)-4,y(predicted[i])-4,8,8);
    ctx.fillStyle='#087e7a';ctx.fillRect(x(i)-2,207-plotResiduals[i]/residualScale*35,4,4);
    ctx.strokeStyle='#087e7a';ctx.lineWidth=2;ctx.beginPath();ctx.arc(x(i),y(value),5,0,Math.PI*2);ctx.stroke();
    ctx.fillStyle='#102b46';ctx.fillText(i+1,x(i)-4,260);
  });
}

function showMaps({maps,parameters,width,height}) {
  const heading=document.createElement('h3');
  heading.textContent='Fitted relaxation maps';
  const note=document.createElement('p');
  note.textContent='Each coloured pixel is a fit from the first noisy acquisition, the same one shown in the preview. The scores above pool results across eight noise realizations.';
  const grid=document.createElement('div');
  grid.className='fitted-maps';
  results.append(heading,note,grid);
  for (const key of parameters) {
    const values=maps[key], included=values.filter(Number.isFinite);
    const low=Math.min(...included), high=Math.max(...included);
    const figure=document.createElement('figure');
    const caption=document.createElement('figcaption');
    caption.textContent=key.toUpperCase()+' map (ms)';
    const canvas=document.createElement('canvas');
    canvas.width=width;
    canvas.height=height;
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label',caption.textContent+' of the fitted phantom');
    const context=canvas.getContext('2d'), pixels=context.createImageData(width,height);
    values.forEach((value,i)=>{
      if (!Number.isFinite(value)) return;
      const t=high===low ? .5 : (value-low)/(high-low);
      pixels.data.set([15+234*t,42+179*t,89+67*t,255],i*4);
    });
    context.putImageData(pixels,0,0);
    const legend=document.createElement('div');
    legend.className='map-legend';
    for (const value of [low,high]) {
      const label=document.createElement('span');
      label.textContent=format(value,1)+' ms';
      legend.append(label);
    }
    figure.append(caption,canvas,legend);
    grid.append(figure);
  }
}

function showSubmission(value) {
  if (value.submissionError) {
    const error=document.createElement('p');
    error.className='fail';
    error.textContent='Error: '+value.submissionError;
    results.append(error);
    return;
  }
  if (!value.code) return;
  const panel=document.createElement('section');
  panel.innerHTML='<h3>Submit your qualifying result</h3><p>Submit the decimal-minute time and the verification code.</p>'+
    '<label>Time in decimal minutes <input type="text" readonly></label> <button type="button">Copy time</button>'+
    '<label>Submission code<textarea rows="3" readonly spellcheck="false"></textarea></label>'+
    '<button type="button">Copy code</button><p role="status"></p>';
  const fields=panel.querySelectorAll('input, textarea');
  fields[0].value=(value.seconds/60).toFixed(3);
  fields[1].value=value.code;
  const copyStatus=panel.querySelector('[role=status]');
  panel.querySelectorAll('button').forEach((button,index)=>{
    button.addEventListener('click',async()=>{
      try {
        await navigator.clipboard.writeText(fields[index].value);
        copyStatus.textContent=index===0?'Time copied.':'Code copied.';
      } catch {
        fields[index].focus();
        fields[index].select();
        copyStatus.textContent='Text selected. Press Ctrl+C or Command+C to copy it.';
      }
    });
  });
  results.append(panel);
}

function finish(message, isError=false) {
  clearTimeout(timer);
  worker?.terminate();
  worker=null;
  feedback.classList.toggle('fail',isError);
  feedback.textContent=isError?'Error: '+message:message;
  updateControls();
}

function run(action) {
  feedback=action==='acquire'?$('acquisition-status'):action==='score'?status:$('fit-status');
  try {
    if (location.protocol==='file:') throw new Error('Open the lab through localhost or GitHub Pages to run the simulation.');
    if (action==='fit-voxel' && !acquisition) throw new Error('Generate the scan data first.');
    const plan=readPlan();
    checkPlan(plan);
    if (action==='score') results.replaceChildren();
    else diagnostics.replaceChildren();
    worker=new Worker('fit-worker.js?v=15');
    const active=worker;
    updateControls();
    feedback.classList.remove('fail');
    feedback.textContent=action==='acquire'?'Generating weighted images…':'Fitting your signal model…';
    const restartTimeout=()=>{
      clearTimeout(timer);
      timer=setTimeout(()=>finish('The calculation timed out.',true),90000);
    };
    restartTimeout();
    active.onerror=()=>finish('The simulation could not start. Reload the page and try again.',true);
    active.onmessage=({data})=>{
      if (worker!==active) return;
      if (data.type==='error') return finish(data.message,true);
      if (data.type==='progress') {
        restartTimeout();
        status.textContent='Completed '+data.run+' of '+data.total+' noise realizations.';
        return;
      }
      if (data.type==='map-progress') {
        restartTimeout();
        status.textContent='Fitting maps · sample '+data.sample+' of '+data.total+'.';
        return;
      }
      const value=data.result;
      if (action==='acquire') {
        showAcquisition(value);
        return finish('Generated '+value.images.length+' weighted images.');
      }
      if (action==='reference') {
        $('reference').textContent=value.pass?'Noiseless check passed.':
          'Noiseless check needs revision. Review the parameter errors below.';
        diagnostics.innerHTML=table(['Reference voxel','T1 error','T2 error','Signal RMSE / peak','Check'],
          value.cases.map(c=>[c.case,...c.errors.map(x=>x===null?'Not estimated':format(x)+'%'),badge(c.pass)]));
      } else if (action==='fit-voxel') showVoxel(value);
      else {
        results.innerHTML='<h3 class="'+(value.pass?'pass':'fail')+'">'+(value.pass?
          'Qualifying time · '+duration(value.seconds):value.parameters.length===1?
          value.parameters[0].toUpperCase()+' results · '+(value.parameters[0]==='t1'?'T2':'T1')+' not estimated':
          'Protocol did not qualify')+'</h3>'+
          table(['Sample','Parameter','Mean (ms)','Pooled CV','Mean error','Check'],
            value.rows.flatMap((row,i)=>value.parameters.map(key=>{
              const r=row[key];
              return [i+1,key.toUpperCase(),format(r.mean,1),format(r.cv)+'%',format(r.error)+'%',badge(r.pass)];
            })));
        showMaps(value);
        showSubmission(value);
      }
      finish('Calculation complete.');
    };
    active.postMessage({action,model:Object.fromEntries(['vectors','constants','prediction','component','loss','minimiser'].map(id=>[id,$(id).value])),plan,signals:action==='fit-voxel'?selectedSignals():undefined});
  } catch (error) {
    finish(error.message,true);
  }
}

const referenceInstructions=$('reference').textContent;
tbody.addEventListener('input',protocolChanged);
for (const id of ['vectors','constants','prediction','component','loss','minimiser']) $(id).addEventListener('input',modelChanged);
$('add').addEventListener('click',addScan);
$('acquire').addEventListener('click',()=>run('acquire'));
$('inspect').addEventListener('click',inspectVoxel);
$('fit-voxel').addEventListener('click',()=>run('fit-voxel'));
$('image-scan').addEventListener('change',paintImage);
$('image-component').addEventListener('change',paintImage);
$('sample').addEventListener('change',()=>{
  if ($('sample').value!=='custom') voxel=acquisition.sampleVoxels[Number($('sample').value)];
  inspectVoxel();
});
$('scan-image').addEventListener('click',event=>{
  if (!acquisition || worker) return;
  const {width,height}=acquisition;
  const rect=event.currentTarget.getBoundingClientRect();
  const x=Math.min(width-1,Math.max(0,Math.floor((event.clientX-rect.left)/rect.width*width)));
  const y=Math.min(height-1,Math.max(0,Math.floor((event.clientY-rect.top)/rect.height*height)));
  voxel=y*width+x;
  $('sample').value='custom';
  inspectVoxel();
});
$('validate').addEventListener('click',()=>run('reference'));
$('score').addEventListener('click',()=>run('score'));
$('stop').addEventListener('click',()=>finish('Calculation stopped.'));
updateControls();
