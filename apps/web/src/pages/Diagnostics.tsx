import {useEffect,useState} from 'react';
type Diagnostic={schema_version:1;webReady:boolean;engineReady:boolean;storageReady:boolean;identityReady:boolean;providers:'not_required';engineState:'ready'|'unavailable'|'not_configured'|'invalid_response';domainReady:false;status:'ready'|'not_ready';recentEvents:string[]};
const allowed=new Set(['ENGINE_UNAVAILABLE','ENGINE_PROTOCOL_INVALID','STORAGE_NOT_READY','IDENTITY_NOT_READY','WEB_ASSETS_MISSING','ENGINE_BUSY','REQUEST_REJECTED']);
function parse(v:unknown):Diagnostic{
 if(!v||typeof v!=='object')throw Error('Unsupported diagnostics.');
 const x=v as Record<string,unknown>;
 if(x.schema_version!==1||!['webReady','engineReady','storageReady','identityReady'].every(k=>typeof x[k]==='boolean')||x.providers!=='not_required'||x.domainReady!==false||!['ready','unavailable','not_configured','invalid_response'].includes(String(x.engineState))||!['ready','not_ready'].includes(String(x.status))||!Array.isArray(x.recentEvents)||x.recentEvents.length>32||!x.recentEvents.every(c=>typeof c==='string'&&allowed.has(c)))throw Error('Unsupported diagnostics.');
 if(x.engineReady!==(x.engineState==='ready')||(!x.engineReady&&(x.storageReady||x.identityReady)))throw Error('Inconsistent diagnostics.');
 return x as Diagnostic;
}
export function Diagnostics({path='/api/diagnostics'}:{path?:string}){
 const [result,setResult]=useState<Diagnostic|null>(null);const [state,setState]=useState<'checking'|'available'|'unavailable'>('checking');const [revision,setRevision]=useState(0);
 useEffect(()=>{const c=new AbortController();setState('checking');setResult(null);
  async function run(){try{if(path!=='/api/diagnostics')throw Error('Unsupported diagnostics path');const res=await fetch(path,{signal:AbortSignal.any([c.signal,AbortSignal.timeout(2500)]),credentials:'omit',cache:'no-store',redirect:'error'});if(![200,503].includes(res.status))throw Error('Diagnostics unavailable');const data=parse(await res.json());if(!c.signal.aborted){setResult(data);setState('available');}}catch{if(!c.signal.aborted)setState('unavailable');}}
  void run();return()=>c.abort();
 },[revision,path]);
 const label=(ready:boolean)=>ready?'Ready':'Not ready';
 return <section aria-label="Runtime diagnostics" className="panel"><h2>Runtime diagnostics</h2><button disabled={state==='checking'} onClick={()=>setRevision(n=>n+1)}>Refresh diagnostics</button><div aria-live="polite">{state==='checking'?<p>Checking runtime readiness…</p>:state==='unavailable'?<p role="alert">Diagnostics unavailable — runtime readiness not established.</p>:result&&<><dl><dt>Web shell</dt><dd>{label(result.webReady)}</dd><dt>Engine</dt><dd>{result.engineState==='not_configured'?'Not configured':label(result.engineReady)}</dd><dt>Authoritative storage</dt><dd>{label(result.storageReady)}</dd><dt>Local identity policy</dt><dd>{label(result.identityReady)}</dd><dt>External providers</dt><dd>Not required in this profile</dd></dl><p>{result.status==='ready'&&result.engineReady?'Runtime ready — not core release acceptance.':'Full runtime readiness not established.'}</p><details><summary>Recent redacted diagnostic events ({result.recentEvents.length})</summary><ul>{result.recentEvents.map((code,i)=><li key={i}>{code}</li>)}</ul></details></>}</div><p className="muted">Readiness is a point-in-time probe, not a full inventory integrity audit.</p></section>;
}
