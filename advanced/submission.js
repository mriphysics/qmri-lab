const LEVEL7_PREFIX = 'QMRL7V1';
const MAX_SUBMISSION_LENGTH = 16000;

async function submissionChecksum(text) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes).slice(0,16),byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function createLevel7Code(plan,model,seconds) {
  const minutes = (seconds/60).toFixed(3);
  const prefix = LEVEL7_PREFIX+'-'+minutes.padStart(8,'0').replace('.','m');
  const payload = JSON.stringify({plan,model});
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(payload)))
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const body = prefix+'.'+encoded;
  return body+'.'+await submissionChecksum(body);
}

async function decodeLevel7Code(input) {
  const code=input.trim();
  if (code.length>MAX_SUBMISSION_LENGTH) throw new Error('The Level 7 code is too long.');
  const match=/^(QMRL7V1-(\d+)m(\d{3}))\.([A-Za-z0-9_-]+)\.([a-f0-9]{32})$/.exec(code);
  if (!match) throw new Error('Paste a complete Level 7 submission code.');
  const [,prefix,whole,fraction,encoded,tag]=match;
  if (await submissionChecksum(prefix+'.'+encoded)!==tag) throw new Error('The code checksum does not match.');
  let payload;
  try {
    const bytes=Uint8Array.from(atob(encoded.replaceAll('-','+').replaceAll('_','/')),char=>char.charCodeAt(0));
    payload=JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('The submission data could not be decoded.');
  }
  return {...payload,minutes:whole.replace(/^0+(?=\d)/,'')+'.'+fraction};
}
