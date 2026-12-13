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
	"github.com/Parsa-Emami/Privattice/internal/importer"
 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
	"github.com/Parsa-Emami/Privattice/internal/remediation"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func simulationHandler(store storage.Store,slots chan struct{})http.HandlerFunc{
	return func(w http.ResponseWriter,r *http.Request){
		reject:=func(status int,code string){writeJSON(w,status,map[string]any{"schema_version":1,"status":"rejected","result":nil,"error":code},r.Method==http.MethodHead)}
		if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
		media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"));if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
		if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"SIMULATION_ORIGIN_INVALID");return}
		if store==nil||store.Health()!=nil{reject(503,"STORAGE_NOT_READY");return}
		select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"GRAPH_BUSY");return}
		ctx,cancel:=context.WithTimeout(r.Context(),2*time.Second);defer cancel()
		raw,err:=io.ReadAll(io.LimitReader(r.Body,4097));if err!=nil{reject(400,"INVALID_JSON");return};if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
		var q remediation.Request
		if issue:=importer.CheckJSON(ctx,raw,q);issue!=nil{if ctx.Err()!=nil{reject(408,"SIMULATION_DEADLINE_OR_CANCELLED");return};reject(400,issue.Code);return}
		if err:=json.Unmarshal(raw,&q);err!=nil{reject(400,"SIMULATION_INVALID_REQUEST");return}
		if err:=q.Validate();err!=nil{reject(422,err.Error());return}
		if !privateapi.Allowed(r.Context(),q.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}
		queryCtx,stop:=context.WithTimeout(ctx,time.Duration(q.DeadlineMS)*time.Millisecond);defer stop()
		stored,err:=store.Load(queryCtx,q.TenantID,q.SnapshotID)
		if err!=nil{switch{case errors.Is(err,storage.ErrNotFound):reject(404,"SNAPSHOT_NOT_FOUND");case errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled):reject(408,"SIMULATION_DEADLINE_OR_CANCELLED");default:reject(503,"STORAGE_UNAVAILABLE")};return}
		result,err:=remediation.Simulate(queryCtx,stored,q)
		if err!=nil{
			var sim *remediation.SimulationError;var build *graph.BuildError
			switch{
			case errors.Is(err,context.Canceled)||errors.Is(err,context.DeadlineExceeded):reject(408,"SIMULATION_DEADLINE_OR_CANCELLED")
			case errors.As(err,&sim):if sim.Code=="SIMULATION_SOURCE_MISMATCH"{reject(409,sim.Code)}else{reject(422,sim.Code)}
			case errors.As(err,&build):reject(422,build.Code)
			default:reject(503,"SIMULATION_FAILED")
			};return
		}
		writeJSON(w,200,map[string]any{"schema_version":1,"status":result.Status,"result":result},false)
	}
}
