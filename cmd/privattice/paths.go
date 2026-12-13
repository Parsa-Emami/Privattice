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
	"github.com/Parsa-Emami/Privattice/internal/risk"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
type pathRequest struct {
	SchemaVersion int `json:"schema_version"`
	TenantID string `json:"tenant_id"`
	SnapshotID string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	EdgeSetHash string `json:"edge_set_hash"`
	Query graph.PathQuery `json:"query"`
}
func pathsHandler(store storage.Store,slots chan struct{})http.HandlerFunc{
	return func(w http.ResponseWriter,r *http.Request){
		reject:=func(status int,code string){writeJSON(w,status,map[string]any{"schema_version":1,"status":"rejected","result":nil,"error":code},r.Method==http.MethodHead)}
		if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
		media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"));if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
		if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"GRAPH_ORIGIN_INVALID");return}
		if store==nil||store.Health()!=nil{reject(503,"STORAGE_NOT_READY");return}
		select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"GRAPH_BUSY");return}
		ctx,cancel:=context.WithTimeout(r.Context(),2*time.Second);defer cancel()
		raw,err:=io.ReadAll(io.LimitReader(r.Body,4097));if err!=nil{reject(400,"INVALID_JSON");return};if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
		var req pathRequest
		if issue:=importer.CheckJSON(ctx,raw,req);issue!=nil{if ctx.Err()!=nil{reject(408,"GRAPH_DEADLINE_OR_CANCELLED");return};reject(400,issue.Code);return}
		if err:=json.Unmarshal(raw,&req);err!=nil||req.SchemaVersion!=1||!projectionID.MatchString(req.TenantID)||!projectionID.MatchString(req.SnapshotID)||!projectionDigest.MatchString(req.SnapshotSHA256)||!projectionDigest.MatchString(req.EdgeSetHash)||!projectionID.MatchString(req.Query.SourceEntityID)||!projectionID.MatchString(req.Query.TargetEntityID){reject(400,"GRAPH_INVALID_REQUEST");return}
		if err:=req.Query.Validate();err!=nil{reject(422,err.Error());return}
		if !privateapi.Allowed(r.Context(),req.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}
		queryCtx,queryCancel:=context.WithTimeout(ctx,time.Duration(req.Query.DeadlineMS)*time.Millisecond);defer queryCancel()
		stored,err:=store.Load(queryCtx,req.TenantID,req.SnapshotID)
		if err!=nil{switch{case errors.Is(err,storage.ErrNotFound):reject(404,"SNAPSHOT_NOT_FOUND");case errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled):reject(408,"GRAPH_DEADLINE_OR_CANCELLED");default:reject(503,"STORAGE_UNAVAILABLE")};return}
		if stored.Commit.SnapshotSHA256!=req.SnapshotSHA256{reject(409,"GRAPH_SOURCE_MISMATCH");return}
		result,err:=graph.Enumerate(queryCtx,stored,req.EdgeSetHash,req.Query)
		if err!=nil{
			var build *graph.BuildError
			if errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled){reject(408,"GRAPH_DEADLINE_OR_CANCELLED");return}
			if errors.As(err,&build){if build.Code=="PROJECTION_HASH_MISMATCH"{reject(409,build.Code)}else{reject(422,build.Code)};return}
			reject(503,"GRAPH_QUERY_FAILED");return
		}
		ranking,err:=risk.Rank(queryCtx,result)
		if err!=nil{
			switch{case errors.Is(err,context.Canceled):ranking=risk.Unavailable("CANCELLED");case errors.Is(err,context.DeadlineExceeded):ranking=risk.Unavailable("DEADLINE_EXCEEDED");default:reject(503,"RISK_RANKING_FAILED");return}
		}
		payload:=struct{graph.PathResult;Ranking risk.Ranking `json:"ranking"`}{result,ranking}
		writeJSON(w,200,map[string]any{"schema_version":1,"status":result.Status,"result":payload},false)
	}
}
