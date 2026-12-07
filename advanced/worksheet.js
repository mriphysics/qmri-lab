const parts = value => Array.isArray(value) ? value : [value,0];
const real = value => Array.isArray(value) ? value[0] : value;
const imag = value => Array.isArray(value) ? value[1] : 0;
const modulus = value => Array.isArray(value) ? Math.hypot(...value) : Math.abs(value);
const project = (value,component) => {
  if (component==='real') return real(value);
  if (component==='imag') return imag(value);
  if (component==='complex') return value;
  return modulus(value);
};

function arithmetic(op,a,b) {
  if (!Array.isArray(a) && !Array.isArray(b)) {
    switch(op) {
      case '+': return a+b;
      case '-': return a-b;
      case '*': return a*b;
      case '/': return a/b;
      case '^': return a**b;
    }
  }
  const [r,i]=parts(a), [s,j]=parts(b);
  switch(op) {
    case '+': return [r+s,i+j];
    case '-': return [r-s,i-j];
    case '*': return [r*s-i*j,r*j+i*s];
    case '/': return [(r*s+i*j)/(s*s+j*j),(i*s-r*j)/(s*s+j*j)];
    default: return NaN;
  }
}

/* Interpret a small arithmetic language without executing student input as code. */
const mathFunctions = new Map([
  ['exp', value=>Array.isArray(value) ? [Math.exp(value[0])*Math.cos(value[1]),Math.exp(value[0])*Math.sin(value[1])] : Math.exp(value)],
  ['abs', modulus], ['real', real], ['imag', imag], ['sqrt', Math.sqrt], ['log', Math.log]
]);

function expression(source, variables) {
  const tokens = [];
  let rest = source.trim().replaceAll('**','^');
  while (rest) {
    const match = /^(?:\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[a-z][a-z0-9_]*|[(),+*/^-])/i.exec(rest);
    if (!match || tokens.length >= 200) throw new Error('Use numbers, variables, and the supported maths symbols.');
    tokens.push(match[0].toLowerCase());
    rest = rest.slice(match[0].length).trimStart();
  }
  let pos = 0;
  const operators = new Map([['+',1],['-',1],['*',2],['/',2],['^',4]]);
  function expect(token) {
    if (tokens[pos++] !== token) throw new Error('Expected '+token+'.');
  }
  function parse(minimum = 0) {
    const token = tokens[pos++];
    let left;
    if (token === '(') {
      left = parse();
      expect(')');
    } else if (token === '-' || token === '+') {
      const operand = parse(3);
      left = values => token === '-' ? arithmetic('*',-1,operand(values)) : operand(values);
    } else if (token && Number.isFinite(Number(token))) {
      left = () => Number(token);
    } else if (token === 'complex') {
      expect('(');
      const re = parse();
      expect(',');
      const im = parse();
      expect(')');
      left = values => [re(values),im(values)];
    } else if (token === 'where') {
      expect('(');
      const condition = parse();
      expect(',');
      const yes = parse();
      expect(',');
      const no = parse();
      expect(')');
      left = values => condition(values) ? yes(values) : no(values);
    } else if (mathFunctions.has(token)) {
      expect('(');
      const operand = parse();
      expect(')');
      left = values => mathFunctions.get(token)(operand(values));
    } else if (variables.has(token)) {
      left = values => values[token];
    } else {
      throw new Error(token ? 'Unknown name or symbol: '+token+'.' : 'Enter a complete equation.');
    }
    while (operators.has(tokens[pos])) {
      const op = tokens[pos], priority = operators.get(op);
      if (priority < minimum) break;
      pos++;
      const right = parse(priority + (op === '^' ? 0 : 1)), previous = left;
      left = values => arithmetic(op,previous(values),right(values));
    }
    return left;
  }
  const evaluate = parse();
  if (pos !== tokens.length) throw new Error('Unexpected '+tokens[pos]+'. Use * for multiplication.');
  return evaluate;
}

const scanComponent = (component,scan) => component==='mixed'
  ? (scan.sequence==='ir' ? 'complex' : 'magnitude')
  : component;

function compileModel({vectors, constants, prediction, loss:lossName='mse', minimiser='simplex', component='magnitude'}, plan) {
  const count = plan.length;
  const components = plan.map(scan=>scanComponent(component,scan));
  if (!['mse','mae'].includes(lossName) || !['simplex','coordinate'].includes(minimiser) ||
      !['magnitude','real','imag','complex','mixed'].includes(component)) {
    throw new Error('Choose a supported component, loss and minimiser.');
  }
  const values = Object.create(null);
  for (const line of vectors.trim().split(/\n+/).filter(line=>line.trim())) {
    const match = /^\s*([a-z][a-z0-9_]*)\s*=\s*\[(.*)\]\s*$/i.exec(line);
    if (!match) throw new Error('Write one vector per line, such as TR = [100, 200, 300].');
    const name = match[1].toLowerCase();
    if (name in values || /^a\d+$/.test(name) || ['where','complex'].includes(name) || mathFunctions.has(name)) {
      throw new Error('Choose a unique vector name other than a fitted constant or function name.');
    }
    const entries = match[2].trim().split(/\s*,\s*/);
    const numbers = entries.map(Number);
    if (entries.some(entry=>!entry) || numbers.length!==count || !numbers.every(Number.isFinite)) {
      throw new Error(match[1]+' must contain exactly '+count+' comma-separated numbers in scan order.');
    }
    values[name] = numbers;
  }

  const roles = [];
  const names = [];
  const bounds = constants.trim().split(/\n+/).map(line=>{
    const match = /^\s*(A\d+|T1|T2)(?:\s+(T1|T2|-))?\s+(\S+)\s+(\S+)\s*$/i.exec(line);
    if (!match) throw new Error('Enter one constant per line, for example A0 0.1 1, T2 0 200, or A1 T2 0 200.');
    const name = match[1].toLowerCase();
    const role = ['t1','t2'].includes(name) ? name : (match[2] ?? '-').toLowerCase();
    if (['t1','t2'].includes(name) && match[2] && match[2].toLowerCase()!==name) {
      throw new Error(match[1]+' already identifies a relaxation parameter. Omit its role or use the same name.');
    }
    const pair = match.slice(3).map(Number);
    if (names.includes(name) || !pair.every(Number.isFinite) || pair[0]>=pair[1] ||
        (role!=='-' && (roles.includes(role) || pair[0]<0))) {
      throw new Error('Use unique names, increasing bounds, and at most one non-negative search range for each relaxation parameter.');
    }
    if (name in values) throw new Error(match[1]+' is already defined as a known vector.');
    names.push(name);
    roles.push(role);
    return pair;
  });
  const relaxation = ['t1','t2'].map(role=>roles.indexOf(role));
  if (bounds.length>5) throw new Error('You declared '+bounds.length+' fitted constants. The limit is five, including T1 and T2.');
  if (relaxation.every(index=>index<0)) throw new Error('Declare T1, T2 or both among your fitted constants.');
  const complexRows=components.filter(mode=>mode==='complex').length;
  const observations=count+complexRows;
  if (observations<bounds.length) {
    throw new Error('Your model has '+bounds.length+' fitted constants, but the selected fit data provide only '+observations+
      ' real observations across '+count+' scans. Add measurements or reduce the number of constants. Complex scans supply two observations each.');
  }
  const evaluate = expression(prediction.replace(/^\s*S\s*=\s*/i,''),new Set([...Object.keys(values),...names]));
  const rows = Array.from({length:count},(_,i)=>Object.fromEntries(
    Object.entries(values).map(([name,vector])=>[name,vector[i]])));

  function fit(complexSignals, inspect=false) {
    const signals = complexSignals.map((value,i)=>project(value,components[i]));
    const predict = (context,i)=>project(evaluate(context),components[i]);
    const assigned = Object.create(null);
    const contexts = rows.map(row=>Object.assign(Object.create(assigned),row));
    function assign(point) {
      names.forEach((name,i)=>{assigned[name]=point[i];});
    }
    const residualLoss = (point, absolute) => {
      if (relaxation.some(index=>index>=0 && point[index]<=0)) return Infinity;
      assign(point);
      let sum = 0;
      for (let i=0; i<count; i++) {
        const residual=modulus(arithmetic('-',signals[i],predict(contexts[i],i)));
        sum+=absolute ? Math.abs(residual) : residual**2;
      }
      return sum/count;
    };
    const loss = point=>residualLoss(point,lossName==='mae');
    const best = minimise(loss,bounds,minimiser);
    const mse = residualLoss(best,false);
    const rmse = Math.sqrt(mse);
    const result = {
      t1:best[relaxation[0]] ?? null, t2:best[relaxation[1]] ?? null,
      constants:names.map((name,i)=>({name:name.toUpperCase(),value:best[i]})),
      signals, predicted:contexts.map(predict), rmse, component, components
    };
    if (inspect) {
      const mean = signals.reduce((sum,value)=>arithmetic('+',sum,arithmetic('/',value,count)),0);
      const variance = signals.reduce((sum,value)=>sum+modulus(arithmetic('-',value,mean))**2,0)/count;
      result.rSquared = component!=='mixed' && variance>0 ? 1-mse/variance : null;
      result.sensitivity = relaxation.flatMap((index,role)=>[.8,1.2].flatMap(factor=>{
        if (index<0) return [];
        const fixed = best[index]*factor;
        const [lo,hi] = bounds[index];
        if (fixed<lo || fixed>hi) return [];
        const withFixed = point => {
          const full = point.slice();
          full.splice(index,0,fixed);
          return full;
        };
        const freeBounds=bounds.filter((_,i)=>i!==index);
        const free = freeBounds.length ? minimise(point=>loss(withFixed(point)),freeBounds,minimiser) : [];
        return [{parameter:role===0?'T1':'T2', change:(factor-1)*100, fixed,
          rmse:Math.sqrt(residualLoss(withFixed(free),false))}];
      }));
    }
    return result;
  }
  return {fit, parameters:['t1','t2'].filter((_,i)=>relaxation[i]>=0), count:bounds.length};
}
