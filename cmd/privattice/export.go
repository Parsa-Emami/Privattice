package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/Parsa-Emami/Privattice/internal/graph"
 report "github.com/Parsa-Emami/Privattice/internal/export"
	"github.com/Parsa-Emami/Privattice/internal/importer"
 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func reportHandler(store storage.Store,slots chan struct{})http.HandlerFunc{return exportHandler(store,slots,false)}
func redactedReportHandler(store storage.Store,slots chan struct{})http.HandlerFunc{return exportHandler(store,slots,true)}
func exportHandler(store storage.Store,slots chan struct{},redacted bool)http.HandlerFunc{
	return func(w http.ResponseWriter,r *http.Request){
		reject:=func(status int,code string){writeJSON(w,status,map[string]any{"schema_version":1,"status":"rejected","result":nil,"error":code},r.Method==http.MethodHead)}
		if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
		media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"));if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
		if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"GRAPH_ORIGIN_INVALID");return}
		if store==nil||store.Health()!=nil{reject(503,"STORAGE_NOT_READY");return}
		select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"GRAPH_BUSY");return}
		ctx,cancel:=context.WithTimeout(r.Context(),2*time.Second);defer cancel()
		raw,err:=io.ReadAll(io.LimitReader(r.Body,4097));if err!=nil{reject(400,"INVALID_JSON");return};if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
		var req report.Request
		if issue:=importer.CheckJSON(ctx,raw,req);issue!=nil{if ctx.Err()!=nil{reject(408,"GRAPH_DEADLINE_OR_CANCELLED");return};reject(400,issue.Code);return}
		if err:=json.Unmarshal(raw,&req);err!=nil||req.SchemaVersion!=1||!projectionID.MatchString(req.TenantID)||!projectionID.MatchString(req.SnapshotID)||!projectionDigest.MatchString(req.SnapshotSHA256)||!projectionDigest.MatchString(req.EdgeSetHash)||!projectionID.MatchString(req.Query.SourceEntityID)||!projectionID.MatchString(req.Query.TargetEntityID){reject(400,"GRAPH_INVALID_REQUEST");return}
		if err:=req.Query.Validate();err!=nil{reject(422,err.Error());return}
		if !privateapi.Allowed(r.Context(),req.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}

  buildReport:=report.Build;if redacted{buildReport=report.BuildRedacted}
  bundle,err:=buildReport(ctx,store,req)
  if err!=nil{
   var build *graph.BuildError
   switch{
   case errors.Is(err,context.Canceled)||errors.Is(err,context.DeadlineExceeded):reject(408,"REPORT_DEADLINE_OR_CANCELLED")
   case errors.Is(err,storage.ErrNotFound):reject(404,"SNAPSHOT_NOT_FOUND")
   case errors.Is(err,report.ErrSourceMismatch):reject(409,"REPORT_SOURCE_MISMATCH")
   case errors.Is(err,report.ErrTooLarge):reject(422,"REPORT_SIZE_LIMIT")
   case errors.As(err,&build):if build.Code=="PROJECTION_HASH_MISMATCH"{reject(409,build.Code)}else{reject(422,build.Code)}
   default:reject(503,"REPORT_UNAVAILABLE")
   };return
  }
  writeJSON(w,200,map[string]any{"schema_version":1,"status":"exported","result":bundle},false)
 }
}
