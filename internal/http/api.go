// Package privateapi enforces the opt-in local-owner API boundary.
package privateapi

import (
 "context"
 "crypto/sha256"
 "crypto/subtle"
 "encoding/hex"
 "encoding/json"
 "errors"
 "io"
 "net/http"
 "os"
 "path/filepath"
 "regexp"
 "strings"
 "time"

 "github.com/Parsa-Emami/Privattice/internal/importer"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
)
const MaxPolicyBytes=4096
const MaxLifetime=24*time.Hour
const markerName="PRIVATE_PROFILE"
var id=regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
var tokenPattern=regexp.MustCompile(`^[a-f0-9]{64}$`)
var ErrPolicy=errors.New("PRIVATE_IDENTITY_UNAVAILABLE")
var ErrScope=errors.New("PRIVATE_TENANT_FORBIDDEN")

type Policy struct{
 SchemaVersion int `json:"schema_version"`
 TenantID string `json:"tenant_id"`
 TokenSHA256 string `json:"token_sha256"`
 ExpiresAt string `json:"expires_at"`
}
type Gate struct{path,tenant string}
type identityKey struct{}
func Allowed(ctx context.Context,tenant string)bool{
 if scoped,ok:=ctx.Value(identityKey{}).(string);ok{return scoped==tenant}
 return true // local-demo only; private gate always inserts identity
}
func readPrivate(path string)([]byte,error){
 info,err:=os.Lstat(path)
 if err!=nil||!info.Mode().IsRegular()||info.Mode().Perm()&0077!=0||!ownedByProcess(info)||info.Size()>MaxPolicyBytes{return nil,ErrPolicy}
 f,err:=os.Open(path);if err!=nil{return nil,ErrPolicy};defer f.Close()
 actual,err:=f.Stat()
 if err!=nil||!os.SameFile(info,actual)||!actual.Mode().IsRegular()||actual.Mode().Perm()&0077!=0||!ownedByProcess(actual){return nil,ErrPolicy}
 raw,err:=io.ReadAll(io.LimitReader(f,MaxPolicyBytes+1))
 if err!=nil||len(raw)>MaxPolicyBytes{return nil,ErrPolicy}
 return raw,nil
}
func loadPolicy(path string)(Policy,time.Time,error){
 raw,err:=readPrivate(path);if err!=nil{return Policy{},time.Time{},ErrPolicy}
 var p Policy
 if importer.CheckJSON(context.Background(),raw,p)!=nil||json.Unmarshal(raw,&p)!=nil||p.SchemaVersion!=1||!id.MatchString(p.TenantID)||!tokenPattern.MatchString(p.TokenSHA256){return Policy{},time.Time{},ErrPolicy}
 expires,err:=time.Parse(time.RFC3339,p.ExpiresAt)
 if err!=nil||expires.After(time.Now().Add(MaxLifetime)){return Policy{},time.Time{},ErrPolicy}
 return p,expires,nil
}
func Open(path string)(*Gate,error){
 if !filepath.IsAbs(path){return nil,ErrPolicy}
 p,expires,err:=loadPolicy(path)
 if err!=nil||!time.Now().Before(expires){return nil,ErrPolicy}
 return &Gate{filepath.Clean(path),p.TenantID},nil
}
// BindRoot marks a new private data root before storage is opened. A demo
// server may never open a marked root; no implicit migration of old data.
func BindRoot(root string,g *Gate)error{
 marker:=filepath.Join(root,markerName)
 info,err:=os.Lstat(marker)
 if err==nil{
  if g==nil||!info.Mode().IsRegular(){return ErrPolicy}
  raw,err:=readPrivate(marker);if err!=nil||string(raw)!=g.tenant+"\n"{return ErrPolicy}
  return nil
 }
 if !errors.Is(err,os.ErrNotExist){return ErrPolicy}
 if g==nil{return nil}
 if !filepath.IsAbs(root){return ErrPolicy}
 if err:=os.MkdirAll(root,0700);err!=nil{return ErrPolicy}
 dir,err:=os.Lstat(root);if err!=nil||!dir.IsDir()||dir.Mode().Perm()&0077!=0||!ownedByProcess(dir){return ErrPolicy}
 entries,err:=os.ReadDir(root);if err!=nil||len(entries)!=0{return ErrPolicy}
 f,err:=os.OpenFile(marker,os.O_CREATE|os.O_EXCL|os.O_WRONLY,0600);if err!=nil{return ErrPolicy}
 _,writeErr:=f.WriteString(g.tenant+"\n");syncErr:=f.Sync();closeErr:=f.Close()
 if writeErr!=nil||syncErr!=nil||closeErr!=nil{return ErrPolicy}
 d,err:=os.Open(root);if err!=nil{return ErrPolicy};defer d.Close()
 if d.Sync()!=nil{return ErrPolicy}
 return nil
}
func reject(w http.ResponseWriter,status int,code string){
 w.Header().Set("Content-Type","application/json; charset=utf-8")
 w.Header().Set("Cache-Control","no-store")
 w.Header().Set("X-Content-Type-Options","nosniff")
 if status==401{w.Header().Set("WWW-Authenticate",`Bearer realm="Privattice local owner"`)}
 w.WriteHeader(status);_ = json.NewEncoder(w).Encode(map[string]any{"schema_version":1,"status":"rejected","result":nil,"error":code})
}
// Wrap does not trust a forwarded identity or a graph ticket. Every private
// request verifies a current owner credential and the fixed tenant policy.
func(g *Gate)Wrap(next http.Handler)http.Handler{
 if g==nil{return next}
 return http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  switch r.URL.Path{case "/healthz","/readyz","/api/v1/meta","/api/v1/diagnostics":next.ServeHTTP(w,r);return}
  if origin:=r.Header.Get("Origin");origin!=""&&origin!="http://"+r.Host{reject(w,403,"PRIVATE_ORIGIN_FORBIDDEN");return}
  values:=r.Header.Values("Authorization")
  if len(values)!=1||!strings.HasPrefix(values[0],"Bearer "){reject(w,401,"PRIVATE_AUTH_REQUIRED");return}
  token:=strings.TrimPrefix(values[0],"Bearer ")
  if !tokenPattern.MatchString(token){reject(w,401,"PRIVATE_AUTH_REQUIRED");return}
  p,expires,err:=loadPolicy(g.path)
  if err!=nil||p.TenantID!=g.tenant{reject(w,503,"PRIVATE_IDENTITY_UNAVAILABLE");return}
  if !time.Now().Before(expires){reject(w,401,"PRIVATE_AUTH_EXPIRED");return}
  hash:=sha256.Sum256([]byte(token));expected,_:=hex.DecodeString(p.TokenSHA256)
  if subtle.ConstantTimeCompare(hash[:],expected)!=1{reject(w,401,"PRIVATE_AUTH_REQUIRED");return}
  if r.URL.Path=="/api/v1/auth/session"{
   if r.Method!="GET"{reject(w,405,"METHOD_NOT_ALLOWED");return}
   w.Header().Set("Content-Type","application/json; charset=utf-8");w.Header().Set("Cache-Control","no-store")
   _=json.NewEncoder(w).Encode(map[string]any{"schema_version":1,"authenticated":true})
   return
  }
  next.ServeHTTP(w,r.WithContext(context.WithValue(r.Context(),identityKey{},g.tenant)))
 })
}
// Scoped is an additional repository boundary for future handlers.
type Scoped struct{inventory.Repository;Tenant string}
func(g *Gate)Scope(repo inventory.Repository)inventory.Repository{
 if g==nil||repo==nil{return repo};return &Scoped{repo,g.tenant}
}
func(s *Scoped)Commit(ctx context.Context,q inventory.CommitRequest)(inventory.CommitResult,error){
 if value,ok:=ctx.Value(identityKey{}).(string);!ok||value!=s.Tenant||q.Snapshot.TenantID!=s.Tenant{return inventory.CommitResult{},ErrScope}
 return s.Repository.Commit(ctx,q)
}
func(s *Scoped)Load(ctx context.Context,tenant,snapshot string)(inventory.StoredSnapshot,error){
 if value,ok:=ctx.Value(identityKey{}).(string);!ok||value!=s.Tenant||tenant!=s.Tenant{return inventory.StoredSnapshot{},ErrScope}
 return s.Repository.Load(ctx,tenant,snapshot)
}

func(s *Scoped)History(ctx context.Context,q inventory.HistoryRequest)(inventory.HistoryPage,error){
 if value,ok:=ctx.Value(identityKey{}).(string);!ok||value!=s.Tenant||q.TenantID!=s.Tenant{return inventory.HistoryPage{},ErrScope}
 reader,ok:=s.Repository.(inventory.HistoryReader);if !ok{return inventory.HistoryPage{},ErrPolicy}
 return reader.History(ctx,q)
}

// Offline maintenance runs under the trusted local OS account, never HTTP.
func(g *Gate)AllowsMaintenanceTenant(tenant string)bool{return g==nil||g.tenant==tenant}

// IdentityReady reports only whether the configured policy is usable. No identity or token is returned.
func(g *Gate)IdentityReady()bool{if g==nil{return true};p,expires,err:=loadPolicy(g.path);return err==nil&&p.TenantID==g.tenant&&time.Now().Before(expires)}
