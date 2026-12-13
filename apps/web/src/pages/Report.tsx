import {useEffect,useRef,useState} from 'react';
import {exportAnalysis,type AnalysisReport,type ProjectionSummary,type ReportQuery} from '../lib/engine-client';
export function ReportPanel({projection,query,apiBasePath}:{projection:ProjectionSummary;query:ReportQuery;apiBasePath:string}){
 const [report,setReport]=useState<AnalysisReport|null>(null);
 const [busy,setBusy]=useState(false);const [error,setError]=useState('');const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function build(){
  active.current?.abort();const c=new AbortController();active.current=c;setBusy(true);setReport(null);setError('');
  try{const data=await exportAnalysis(apiBasePath,projection,query,c.signal);if(!c.signal.aborted)setReport(data);}
  catch(reason){if(!c.signal.aborted)setError(reason instanceof Error?reason.message:'Report unavailable.');}
  finally{if(active.current===c)setBusy(false);}
 }
 function download(){
  if(!report)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(report.bundle,null,2)+'\n'],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='privattice-analysis-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 return <section aria-label="Portable analysis report" style={{overflowWrap:'anywhere'}}>
 <h4>Portable analysis report</h4><p>Recompute this query from the saved snapshot and export a checksummed JSON report. The report is not an authorization decision or a signature of authenticity. Exported evidence may contain private inventory labels; keep it local.</p>
 <button disabled={busy} onClick={()=>void build()}>{busy?'Generating report…':'Generate analysis report'}</button>
 {busy&&<button onClick={()=>{active.current?.abort();setBusy(false);setError('Report generation cancelled.');}}>Cancel report</button>}
 {error&&<p role="alert">{error} No report is available to download.</p>}
 {!busy&&!report&&!error&&<p>No report generated.</p>}
 {report&&<div aria-live="polite"><p>{report.analysis.status==='partial'?'Partial report — '+report.analysis.truncation_reason:'Complete bounded report'} · {report.analysis.paths.length} potential paths</p><p>{report.analysis.paths.length===0?'No potential paths returned. This does not prove absence of access.':'Only returned paths are included.'}</p>
 <p>Payload SHA-256: <code>{report.bundle.payload_sha256}</code></p><p>Snapshot digest: <code>{projection.snapshot_sha256}</code></p><p>Rules: privattice-bounded-simple-path-v1 · privattice-risk-v1</p><p>Query budgets: depth {query.max_depth} · paths {query.max_paths} · expansions {query.max_expanded_vertices} · deadline {query.deadline_ms} ms · edge ceiling 50000.</p>
 <details><summary>Included entity labels</summary><ul>{report.entities.slice(0,20).map(e=><li key={e.id}>{e.id}: {e.display_name}</li>)}</ul><p>Showing {Math.min(report.entities.length,20)} of {report.entities.length} labels. All included evidence is in the JSON.</p></details>
 <button onClick={download}>Download JSON report</button></div>}
 </section>;
}
