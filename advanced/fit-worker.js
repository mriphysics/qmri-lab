importScripts('../challenge-core.js?v=20261207-1');
importScripts('worksheet.js?v=14');
importScripts('submission.js?v=1');

const core = self.QMRIChallenge;
const phantom = core.buildSyntheticPhantom();
const VOXELS = 48;
const LIMIT = 10;
const phases = [.32,-.83,1.17,-1.39,.69];
const phaseByVoxel = new Float64Array(core.W*core.H);
phantom.groups.forEach((group,i)=>group.forEach(index=>{phaseByVoxel[index]=phases[i];}));
const zero = new Float64Array(core.W*core.H);
const noisePhantom = {t1:zero,t2:zero,rho:zero};

function signedSignal(scan,t1,t2,rho) {
  const recovery=scan.sequence==='ir' ? 1-2*Math.exp(-scan.ti/t1)+Math.exp(-scan.tr/t1) : 1-Math.exp(-scan.tr/t1);
  return rho*recovery*Math.exp(-scan.te/t2);
}

function phasedSignal(signal,phase) {
  return [signal*Math.cos(phase),signal*Math.sin(phase)];
}

function voxelSignals(images,index) {
  return images.map(({re,im})=>[re[index],im[index]]);
}
// Search a normalised parameter space so milliseconds and signal scale
// do not require different convergence tolerances.
function minimise(loss, bounds, method) {
  const n = bounds.length;
  if (n < 1 || n > 5 || !bounds.every(pair => Array.isArray(pair) &&
      pair.length === 2 && pair.every(Number.isFinite) && pair[0] < pair[1])) {
    throw new Error('Provide one to five valid [min, max] pairs.');
  }
  const physical = point => point.map((x, i) => bounds[i][0] + x * (bounds[i][1] - bounds[i][0]));
  function evaluate(point) {
    const x = point.map(v => Math.max(0, Math.min(1, v)));
    const value = loss(physical(x));
    return {x, value:Number.isFinite(value) ? value : Infinity};
  }
  const sort = (a, b) => a.value - b.value;
  const gridSize=n===5 ? 4 : n<4 ? 7 : 5;
  const gridAxes=bounds.map(([lo,hi])=>lo>0 && hi/lo>20
    ? Array.from({length:9},(_,i)=>(i/8)**2)
    : Array.from({length:gridSize},(_,i)=>i/(gridSize-1)));
  const grid=[];
  function seed(point) {
    if (point.length===n) grid.push(evaluate(point));
    else for (const value of gridAxes[point.length]) seed([...point,value]);
  }
  seed([]);
  grid.sort(sort);
  if (!Number.isFinite(grid[0].value)) throw new Error('The objective must return a finite number for at least one candidate.');
  let best = grid[0];
  const starts = [best];
  for (const candidate of grid) {
    if (starts.length === 3) break;
    if (starts.every(start => Math.hypot(...start.x.map((v,i) => v-candidate.x[i])) >= .35)) starts.push(candidate);
  }
  for (const start of starts) {
    if (method==='coordinate') {
      let candidate=start, stride=.25;
      for (let step=0; step<180 && stride>=1e-5; step++) {
        const prior=candidate;
        for (let axis=0; axis<n; axis++) {
          for (const direction of [-1,1]) {
            const point=candidate.x.slice();
            point[axis]+=direction*stride;
            const trial=evaluate(point);
            if (trial.value<candidate.value) candidate=trial;
          }
        }
        if (candidate===prior) stride/=2;
      }
      if (candidate.value<best.value) best=candidate;
      continue;
    }
    const simplex = [start, ...start.x.map((_, k) =>
      evaluate(start.x.map((x, i) => {
        const step=gridAxes[i].length===9 ? .04 : .12;
        return i===k ? x+(x>.85?-step:step) : x;
      })))];
    for (let step = 0; step < 180; step++) {
      simplex.sort(sort);
      const first = simplex[0], last = simplex[n];
      if (simplex.every(vertex => Math.hypot(...vertex.x.map((x,i)=>x-first.x[i])) < 1e-5)) break;
      const centre = first.x.map((_,i) => simplex.slice(0,n).reduce((sum,v)=>sum+v.x[i],0)/n);
      const along = k => evaluate(centre.map((x,i)=>x+k*(x-last.x[i])));
      const reflected = along(1);
      if (reflected.value < first.value) {
        const expanded = along(2);
        simplex[n] = expanded.value < reflected.value ? expanded : reflected;
      } else if (reflected.value < simplex[n-1].value) {
        simplex[n] = reflected;
      } else {
        const contracted = along(reflected.value < last.value ? .5 : -.5);
        if (contracted.value < Math.min(last.value, reflected.value)) simplex[n] = contracted;
        else for (let i = 1; i <= n; i++) simplex[i] = evaluate(simplex[i].x.map((x,j)=>(x+first.x[j])/2));
      }
    }
    simplex.sort(sort);
    if (simplex[0].value < best.value) best = simplex[0];
  }
  return physical(best.x);
}

function checkReference(fit, plan) {
  const truths = [[670,91,.83], [1620,167,1.13], [1080,53,.96]];
  const cases = truths.map(([t1,t2,rho], index) => {
    const signals = plan.map(scan=>phasedSignal(signedSignal(scan,t1,t2,rho),phases[index]));
    const result = fit(signals);
    const peak=Math.max(...result.signals.map(modulus));
    const errors = [result.t1===null?null:Math.abs(result.t1/t1-1)*100,
      result.t2===null?null:Math.abs(result.t2/t2-1)*100, result.rmse/(peak || 1)*100];
    return {case:index+1, errors, pass:errors.slice(0,2).every(error=>error===null || error<=LIMIT) && errors[2]<=3};
  });
  return {cases, pass:cases.every(c=>c.pass)};
}

function simulateAveraged(plan, run) {
  const counts=plan.map(scan=>scan.nsa ?? 1);
  const images=plan.map(()=>({re:new Float64Array(zero.length),im:new Float64Array(zero.length)}));
  plan.forEach((scan,row)=>{
    const {re,im}=images[row];
    for (let i=0;i<zero.length;i++) {
      if (!phantom.t1[i]) continue;
      const signal=signedSignal(scan,phantom.t1[i],phantom.t2[i],phantom.rho[i]);
      [re[i],im[i]]=phasedSignal(signal,phaseByVoxel[i]);
    }
  });
  // Each repeat and quadrature has its own independent noise stream.
  for (let repeat=0;repeat<Math.max(...counts);repeat++) {
    const realNoise=core.simulateProtocol(plan,'advanced-real-'+repeat,noisePhantom,run);
    const imagNoise=core.simulateProtocol(plan,'advanced-imag-'+repeat,noisePhantom,run);
    images.forEach(({re,im},row)=>{
      if (repeat>=counts[row]) return;
      for (let i=0;i<zero.length;i++) {
        re[i]+=realNoise[row][i]/counts[row];
        im[i]+=imagNoise[row][i]/counts[row];
      }
    });
  }
  return images;
}

function acquireImages(plan, run=0) {
  // Assign common noise in canonical order while returning measurements in
  // the student's original order.
  const ranks = plan.map((scan,index)=>({scan,index})).sort((a,b)=>
    a.scan.sequence.localeCompare(b.scan.sequence) || a.scan.ti-b.scan.ti ||
    a.scan.tr-b.scan.tr || a.scan.te-b.scan.te || (a.scan.nsa ?? 1)-(b.scan.nsa ?? 1));
  const sortedImages=simulateAveraged(ranks.map(row=>row.scan),run);
  const images=[];
  ranks.forEach(({index},rank)=>{images[index]=sortedImages[rank];});
  return images;
}

function protocolSeconds(plan) {
  return plan.reduce((sum,scan)=>sum+scan.tr*(scan.nsa ?? 1),0)*core.PHASE_LINES/1000;
}

function score(fit, plan, parameters, includeMaps=true) {
  const groups = phantom.groups.map(group =>
    Array.from({length:VOXELS},(_,i)=>group[Math.floor(i*group.length/VOXELS)]));
  const estimates = groups.map(()=>({t1:[], t2:[]}));
  const maps=Object.fromEntries(parameters.map(key=>[key,new Float32Array(core.W*core.H).fill(NaN)]));
  let firstImages;
  for (let run=0; run<core.NOISE_RUNS; run++) {
    const images=acquireImages(plan,run);
    if (includeMaps && run===0) firstImages=images;
    groups.forEach((group,i)=>group.forEach(index=>{
      const result=fit(voxelSignals(images,index));
      for (const parameter of parameters) {
        estimates[i][parameter].push(result[parameter]);
        if (includeMaps && run===0) maps[parameter][index]=result[parameter];
      }
    }));
    self.postMessage({type:'progress', run:run+1, total:core.NOISE_RUNS});
  }
  const rows = estimates.map((sample,i)=>Object.fromEntries(parameters.map(key=>{
    const truth=phantom[key][groups[i][0]], values=sample[key];
    const mean=values.reduce((sum,x)=>sum+x,0)/values.length;
    const sd=Math.sqrt(values.reduce((sum,x)=>sum+(x-mean)**2,0)/(values.length-1));
    const cv=100*sd/mean, error=100*(mean-truth)/truth;
    return [key,{mean,cv,error,pass:cv<LIMIT && Math.abs(error)<=LIMIT}];
  })));
  const seconds=protocolSeconds(plan);
  // Complete the first acquisition's maps using the same voxel-wise fit.
  for (const [i,group] of (includeMaps ? phantom.groups : []).entries()) {
    self.postMessage({type:'map-progress',sample:i+1,total:phantom.groups.length});
    for (const index of group) {
      if (Number.isFinite(maps[parameters[0]][index])) continue;
      const result=fit(voxelSignals(firstImages,index));
      for (const key of parameters) maps[key][index]=result[key];
    }
  }
  return {rows, parameters, maps, width:core.W, height:core.H,
    pass:parameters.length===2 && rows.every(row=>row.t1.pass && row.t2.pass), seconds};
}

function validateSubmissionInputs(plan,model) {
  if (!Array.isArray(plan) || plan.length<1 || plan.length>12 ||
      !plan.every(scan=>scan && ['ir','se'].includes(scan.sequence) &&
        [scan.ti,scan.tr,scan.te].every(Number.isFinite) && !core.timingProblem(scan) &&
        Number.isInteger(scan.nsa) && scan.nsa>=1 && scan.nsa<=64)) {
    throw new Error('The code contains an invalid acquisition protocol.');
  }
  if (!model || !['vectors','constants','prediction','component','loss','minimiser'].every(
      key=>typeof model[key]==='string' && model[key].length<=4000)) {
    throw new Error('The code contains an invalid fitting model.');
  }
}

self.onmessage = async ({data:{action, model, plan, signals, code}}) => {
  try {
    if (action==='verify') {
      const submission=await decodeLevel7Code(code);
      validateSubmissionInputs(submission.plan,submission.model);
      if ((protocolSeconds(submission.plan)/60).toFixed(3)!==submission.minutes) {
        throw new Error('The code’s time differs from the recalculated scan time.');
      }
      const {fit,parameters}=compileModel(submission.model,submission.plan);
      const {rows,pass,seconds}=score(fit,submission.plan,parameters,false);
      const minutesText=(seconds/60).toFixed(3);
      self.postMessage({type:'result',result:{
        valid:pass, minutesText, seconds,
        rows, plan:submission.plan, model:submission.model
      }});
      return;
    }
    if (action==='acquire') {
      const images=acquireImages(plan);
      const sampleVoxels=phantom.groups.map(group=>group[Math.floor(group.length/2)]);
      self.postMessage({type:'result',result:{images,sampleVoxels,width:core.W,height:core.H}},images.flatMap(({re,im})=>[re.buffer,im.buffer]));
      return;
    }
    const {fit, parameters}=compileModel(model,plan);
    let result;
    if (action==='reference') result=checkReference(fit,plan);
    if (action==='fit-voxel') {
      result=fit(signals,true);
    }
    if (action==='score') {
      result=score(fit,plan,parameters);
      if (result.pass) {
        try {
          validateSubmissionInputs(plan,model);
          const generated=await createLevel7Code(plan,model,result.seconds);
          if (generated.length>MAX_SUBMISSION_LENGTH) throw new Error('The worksheet is too long to encode.');
          result.code=generated;
        } catch (error) {
          result.submissionError=error.message;
        }
      }
    }
    self.postMessage({type:'result', result});
  } catch (error) {
    self.postMessage({type:'error', message:error.message || String(error)});
  }
};
