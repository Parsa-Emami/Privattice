package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"regexp"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/graph"
	"github.com/Parsa-Emami/Privattice/internal/importer"
 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)

type projectionRequest struct {
	SchemaVersion int `json:"schema_version"`
	TenantID string `json:"tenant_id"`
	SnapshotID string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
}
type projectionResponse struct {
	SchemaVersion int `json:"schema_version"`
	Status string `json:"status"`
	Result *graph.Summary `json:"result"`
	Error string `json:"error,omitempty"`
	RebuildTicket string `json:"rebuild_ticket,omitempty"`
}
var projectionID=regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
var projectionDigest=regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)

func projectionHandler(store storage.Store,slots chan struct{},tickets *graph.Tickets) http.HandlerFunc{
	return func(w http.ResponseWriter,r *http.Request){
		reject:=func(status int,code string){writeJSON(w,status,projectionResponse{SchemaVersion:1,Status:"rejected",Error:code},r.Method==http.MethodHead)}
		if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
		media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
		if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"GRAPH_ORIGIN_INVALID");return}
		if store==nil||store.Health()!=nil{reject(503,"STORAGE_NOT_READY");return}
		select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"GRAPH_BUSY");return}
		ctx,cancel:=context.WithTimeout(r.Context(),contracts.MaxValidationDuration);defer cancel()
		raw,err:=io.ReadAll(io.LimitReader(r.Body,4097))
		if err!=nil{reject(400,"INVALID_JSON");return}
		if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
		var request projectionRequest
		if issue:=importer.CheckJSON(ctx,raw,request);issue!=nil{
			if ctx.Err()!=nil{reject(408,"GRAPH_DEADLINE_OR_CANCELLED");return}
			reject(400,issue.Code);return
		}
		if err:=json.Unmarshal(raw,&request);err!=nil||request.SchemaVersion!=1||!projectionID.MatchString(request.TenantID)||!projectionID.MatchString(request.SnapshotID)||!projectionDigest.MatchString(request.SnapshotSHA256){reject(400,"GRAPH_INVALID_REQUEST");return}
		if !privateapi.Allowed(r.Context(),request.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}
		stored,err:=store.Load(ctx,request.TenantID,request.SnapshotID)
		if err!=nil{
			switch{case errors.Is(err,storage.ErrNotFound):reject(404,"SNAPSHOT_NOT_FOUND");case errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled):reject(408,"GRAPH_DEADLINE_OR_CANCELLED");default:reject(503,"STORAGE_UNAVAILABLE")}
			return
		}
		if stored.Commit.SnapshotSHA256!=request.SnapshotSHA256{reject(409,"GRAPH_SOURCE_MISMATCH");return}
		p,err:=graph.Build(ctx,stored,graph.DefaultLimits())
		if err!=nil{
			var build *graph.BuildError
			if !errors.As(err,&build){reject(503,"GRAPH_BUILD_FAILED");return}
			if errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled){reject(408,build.Code);return}
			reject(422,build.Code);return
		}
		summary:=p.Summary()
		ticket,err:=tickets.Issue(graph.ScopeFromSummary(summary));if err!=nil{reject(503,"GRAPH_REBUILD_UNAVAILABLE");return}
		writeJSON(w,200,projectionResponse{SchemaVersion:1,Status:"complete",Result:&summary,RebuildTicket:ticket},false)
	}
}

type rebuildRequest struct {
	SchemaVersion int `json:"schema_version"`
	TenantID string `json:"tenant_id"`
	SnapshotID string `json:"snapshot_id"`
	SnapshotSHA256 string `json:"snapshot_sha256"`
	EdgeSetHash string `json:"edge_set_hash"`
	Ticket string `json:"rebuild_ticket"`
}

func rebuildHandler(store storage.Store,slots chan struct{},tickets *graph.Tickets) http.HandlerFunc{
	return func(w http.ResponseWriter,r *http.Request){
		reject:=func(status int,code string){writeJSON(w,status,projectionResponse{SchemaVersion:1,Status:"rejected",Error:code},r.Method==http.MethodHead)}
		if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
		media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
		if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"GRAPH_ORIGIN_INVALID");return}
		if tickets==nil||store==nil||store.Health()!=nil{reject(503,"GRAPH_REBUILD_UNAVAILABLE");return}
		select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"GRAPH_BUSY");return}
		ctx,cancel:=context.WithTimeout(r.Context(),contracts.MaxValidationDuration);defer cancel()
		raw,err:=io.ReadAll(io.LimitReader(r.Body,4097))
		if err!=nil{reject(400,"INVALID_JSON");return}
		if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
		var request rebuildRequest
		if issue:=importer.CheckJSON(ctx,raw,request);issue!=nil{
			if ctx.Err()!=nil{reject(408,"GRAPH_DEADLINE_OR_CANCELLED");return}
			reject(400,issue.Code);return
		}
		if err:=json.Unmarshal(raw,&request);err!=nil||request.SchemaVersion!=1||!projectionID.MatchString(request.TenantID)||!projectionID.MatchString(request.SnapshotID)||!projectionDigest.MatchString(request.SnapshotSHA256)||!projectionDigest.MatchString(request.EdgeSetHash){reject(400,"GRAPH_INVALID_REQUEST");return}
		if !privateapi.Allowed(r.Context(),request.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}
		scope:=graph.RebuildScope{TenantID:request.TenantID,SnapshotID:request.SnapshotID,SnapshotSHA256:request.SnapshotSHA256,EdgeSetHash:request.EdgeSetHash}
		if err:=tickets.Consume(request.Ticket,scope);err!=nil{
			if errors.Is(err,graph.ErrRebuildUnavailable){reject(503,err.Error());return}
			reject(403,err.Error());return
		}
		p,err:=graph.Rebuild(ctx,store,scope)
		if err!=nil{
			var build *graph.BuildError
			switch{
			case errors.Is(err,storage.ErrNotFound):reject(404,"SNAPSHOT_NOT_FOUND")
			case errors.Is(err,graph.ErrRebuildScope):reject(409,err.Error())
			case errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled):reject(408,"GRAPH_DEADLINE_OR_CANCELLED")
			case errors.As(err,&build):reject(422,build.Code)
			default:reject(503,"STORAGE_UNAVAILABLE")
			}
			return
		}
		summary:=p.Summary()
		ticket,err:=tickets.Issue(graph.ScopeFromSummary(summary));if err!=nil{reject(503,"GRAPH_REBUILD_UNAVAILABLE");return}
		writeJSON(w,200,projectionResponse{SchemaVersion:1,Status:"complete",Result:&summary,RebuildTicket:ticket},false)
	}
}
