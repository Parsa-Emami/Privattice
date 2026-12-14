import {useEffect,useRef,useState} from 'react';
import {exportRedacted,type ProjectionSummary,type ReportQuery,type RedactedReport} from '../lib/engine-client';

export function RedactedReportPanel({projection,query,apiBasePath}:{projection:ProjectionSummary;query:ReportQuery;apiBasePath:string}){
 const [report,setReport]=useState<RedactedReport|null>(null);const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [page,setPage]=useState(0);const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function build(){
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setReport(null);setPage(0);setError('');
  try{const data=await exportRedacted(apiBasePath,projection,query,c.signal);if(!c.signal.aborted)setReport(data);}
  catch(reason){if(!c.signal.aborted)setError(reason instanceof Error?reason.message:'Redacted report unavailable.');}
  finally{if(active.current===c)setBusy(false);}
 }
 function download(){
  if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report.bundle,null,2)+'\n'],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='privattice-redacted-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 return <section aria-label="Redacted sharing report" style={{overflowWrap:'anywhere'}}>
 <h4>Redacted sharing report</h4><p>Engine-generated, report-scoped aliases replace source identifiers, raw digests and record references. Names, timestamps, free text and the alias key are omitted. Graph structure, permission categories, counts and scores remain; review them before sharing. This is pseudonymization, not guaranteed anonymity.</p>
 <button disabled={busy} onClick={()=>void build()}>{busy?'Generating redacted report…':'Generate redacted report'}</button>
 {busy&&<button onClick={()=>{active.current?.abort();setBusy(false);setError('Redacted report cancelled.');}}>Cancel redacted report</button>}
 {error&&<p role="alert">{error} No redacted download available.</p>}
 {!busy&&!report&&!error&&<p>No redacted report generated.</p>}
 {report&&<div aria-live="polite"><p>{report.status==='partial'?'Partial redacted report — '+report.reason:'Complete bounded redacted report'} · {report.paths.length} potential paths</p><p>Payload checksum: <code>{report.bundle.payload_sha256}</code></p><p>Not an authorization decision. No original identifier mapping is included.</p>
 {report.paths.length===0?<p>No potential paths returned; absence of access is not established.</p>:<><div className="path-table-scroll" role="region" aria-label="Redacted path table" tabIndex={0}><table><caption>Report-local path aliases</caption><thead><tr><th scope="col">Path</th><th scope="col">Entity aliases</th><th scope="col">Relationship aliases</th></tr></thead><tbody>{report.paths.slice(page*10,(page+1)*10).map((p,i)=><tr key={page*10+i}><th scope="row">{page*10+i+1}</th><td>{p.entity_ids.map(id=><p key={id}><code>{id}</code></p>)}</td><td>{p.relationship_ids.map(id=><p key={id}><code>{id}</code></p>)}</td></tr>)}</tbody></table></div><button disabled={page===0} onClick={()=>setPage(n=>n-1)}>Previous redacted paths</button><button disabled={(page+1)*10>=report.paths.length} onClick={()=>setPage(n=>n+1)}>Next redacted paths</button></>}
 <button onClick={download}>Download redacted JSON report</button></div>}
 </section>;
}
