package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/importer"
 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
	"github.com/Parsa-Emami/Privattice/internal/storage"
)
func resolutionHandler(store storage.Store,slots chan struct{})http.HandlerFunc{
	return func(w http.ResponseWriter,r *http.Request){
		reject:=func(status int,code string){writeJSON(w,status,map[string]any{"schema_version":1,"status":"rejected","result":nil,"error":code},r.Method==http.MethodHead)}
		if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
		media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"));if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
		if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"RESOLUTION_ORIGIN_INVALID");return}
		if store==nil||store.Health()!=nil{reject(503,"RESOLUTION_STORAGE_UNAVAILABLE");return}
		select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"RESOLUTION_BUSY");return}
		ctx,cancel:=context.WithTimeout(r.Context(),contracts.MaxValidationDuration);defer cancel()
		raw,err:=io.ReadAll(io.LimitReader(r.Body,4097));if err!=nil{reject(400,"INVALID_JSON");return};if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
		var req inventory.ResolutionRequest
		if issue:=importer.CheckJSON(ctx,raw,req);issue!=nil{if ctx.Err()!=nil{reject(408,"RESOLUTION_DEADLINE_OR_CANCELLED");return};reject(400,issue.Code);return}
		if err:=json.Unmarshal(raw,&req);err!=nil{reject(400,"RESOLUTION_INVALID_REQUEST");return}
		if !privateapi.Allowed(r.Context(),req.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}
		result,err:=inventory.ResolveGrant(ctx,store,req)
		if err!=nil{
			var resolution *inventory.ResolutionError
			switch{
			case errors.Is(err,context.DeadlineExceeded)||errors.Is(err,context.Canceled):reject(408,"RESOLUTION_DEADLINE_OR_CANCELLED")
			case errors.Is(err,storage.ErrNotFound):reject(404,"RESOLUTION_SNAPSHOT_NOT_FOUND")
			case errors.As(err,&resolution):
				switch resolution.Code{case "RESOLUTION_STORAGE_UNAVAILABLE":reject(503,resolution.Code);case "RESOLUTION_SOURCE_MISMATCH":reject(409,resolution.Code);default:reject(422,resolution.Code)}
			default:reject(503,"RESOLUTION_STORAGE_UNAVAILABLE")
			}
			return
		}
		writeJSON(w,200,map[string]any{"schema_version":1,"status":"complete","result":result},false)
	}
}
