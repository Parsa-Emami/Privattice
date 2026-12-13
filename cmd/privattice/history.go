package main

import (
 "context"
 "encoding/json"
 "errors"
 "io"
 "mime"
 "net/http"
 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
 "github.com/Parsa-Emami/Privattice/internal/contracts"
 "github.com/Parsa-Emami/Privattice/internal/importer"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func historyHandler(store storage.Store,slots chan struct{})http.HandlerFunc{
 return func(w http.ResponseWriter,r *http.Request){
  reject:=func(status int,code string){writeJSON(w,status,map[string]any{"schema_version":1,"status":"rejected","result":nil,"error":code},r.Method==http.MethodHead)}
  if r.Method!=http.MethodPost{w.Header().Set("Allow","POST");reject(405,"METHOD_NOT_ALLOWED");return}
  if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(403,"HISTORY_ORIGIN_INVALID");return}
  media,_,err:=mime.ParseMediaType(r.Header.Get("Content-Type"));if err!=nil||media!="application/json"{reject(415,"CONTENT_TYPE_UNSUPPORTED");return}
  if store==nil||store.Health()!=nil{reject(503,"HISTORY_STORAGE_UNAVAILABLE");return}
  reader,ok:=store.(inventory.HistoryReader);if !ok{reject(503,"HISTORY_STORAGE_UNAVAILABLE");return}
  select{case slots<-struct{}{}:defer func(){<-slots}();default:reject(429,"HISTORY_BUSY");return}
  ctx,cancel:=context.WithTimeout(r.Context(),contracts.MaxValidationDuration);defer cancel()
  raw,err:=io.ReadAll(io.LimitReader(r.Body,4097));if err!=nil{reject(400,"INVALID_JSON");return};if len(raw)>4096{reject(413,"REQUEST_TOO_LARGE");return}
  var q inventory.HistoryRequest
  if issue:=importer.CheckJSON(ctx,raw,q);issue!=nil{if ctx.Err()!=nil{reject(408,"HISTORY_DEADLINE_OR_CANCELLED");return};reject(400,issue.Code);return}
  if err:=json.Unmarshal(raw,&q);err!=nil||!q.Valid(){reject(422,"HISTORY_INVALID_REQUEST");return}
  if !privateapi.Allowed(ctx,q.TenantID){reject(403,"PRIVATE_TENANT_FORBIDDEN");return}
  page,err:=reader.History(ctx,q)
  if err!=nil{switch{case errors.Is(err,context.Canceled)||errors.Is(err,context.DeadlineExceeded):reject(408,"HISTORY_DEADLINE_OR_CANCELLED");case errors.Is(err,privateapi.ErrScope):reject(403,"PRIVATE_TENANT_FORBIDDEN");default:reject(503,"HISTORY_STORAGE_UNAVAILABLE")};return}
  writeJSON(w,200,map[string]any{"schema_version":1,"status":"complete","result":page},false)
 }
}
