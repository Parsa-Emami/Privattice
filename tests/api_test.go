//go:build linux

package storage_test

import (
 "context"
 "crypto/rand"
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "net/http"
 "net/http/httptest"
 "os"
 "path/filepath"
 "strings"
 "testing"
 "time"

 privateapi "github.com/Parsa-Emami/Privattice/internal/http"
 "github.com/Parsa-Emami/Privattice/internal/inventory"
 "github.com/Parsa-Emami/Privattice/internal/storage"
)
func c19Read(t *testing.T,name string)[]byte{
 t.Helper();b,err:=os.ReadFile(filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C19",name));if err!=nil{t.Fatal(err)};return b
}
func TestC19FixtureHashes(t *testing.T){
 var m fixtureManifest;if err:=json.Unmarshal(c19Read(t,"manifest.json"),&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{d:=sha256.Sum256(c19Read(t,filepath.Base(f.Path)));if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture hash")}}
}
func TestC19PrivateOwnerBoundary(t *testing.T){
 ctx:=context.Background();dir:=t.TempDir();path:=filepath.Join(dir,"policy.json");root:=filepath.Join(dir,"data")
 var bytes [32]byte;if _,err:=rand.Read(bytes[:]);err!=nil{t.Fatal(err)}
 token:=hex.EncodeToString(bytes[:]);d:=sha256.Sum256([]byte(token))
 p:=privateapi.Policy{SchemaVersion:1,TenantID:"tenant:demo",TokenSHA256:hex.EncodeToString(d[:]),ExpiresAt:time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}
 write:=func(){t.Helper();raw,_:=json.Marshal(p);if err:=os.WriteFile(path,raw,0600);err!=nil{t.Fatal(err)}}
 write();gate,err:=privateapi.Open(path);if err!=nil{t.Fatal(err)}
 if err:=privateapi.BindRoot(root,gate);err!=nil{t.Fatal(err)}
 if err:=privateapi.BindRoot(root,nil);err==nil{t.Fatal("private root downgrade")}
 store,err:=storage.OpenFileStore(root);if err!=nil{t.Fatal(err)};defer store.Close(ctx)
 scoped:=gate.Scope(store)
 var seed inventory.CommitRequest;if err:=json.Unmarshal(c19Read(t,"snapshot-positive.json"),&seed.Snapshot);err!=nil{t.Fatal(err)}
 seed.SchemaVersion=1;seed.APIVersion="v1";seed.RequestID="c19-auth"
 if _,err:=scoped.Commit(ctx,seed);err==nil{t.Fatal("missing context admitted")}
 calls:=0
 handler:=gate.Wrap(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  calls++
  if !privateapi.Allowed(r.Context(),"tenant:demo")||privateapi.Allowed(r.Context(),"tenant:other"){t.Error("tenant scope")}
  if _,err:=scoped.Commit(r.Context(),seed);err!=nil{t.Error(err)}
  if _,err:=scoped.Load(r.Context(),"tenant:other",seed.Snapshot.SnapshotID);err==nil{t.Error("cross tenant load")}
  w.WriteHeader(204)
 }))
 run:=func(value string,origin string,duplicate bool)int{
  t.Helper();req:=httptest.NewRequest("POST","http://127.0.0.1/api/v1/snapshots",nil);req.Header.Set("X-Owner","owner");req.Header.Set("X-Tenant-ID","tenant:demo")
  if value!=""{req.Header.Set("Authorization",value)};if duplicate{req.Header.Add("Authorization",value)};if origin!=""{req.Header.Set("Origin",origin)}
  response:=httptest.NewRecorder();handler.ServeHTTP(response,req);if strings.Contains(response.Body.String(),token){t.Fatal("credential disclosed")};return response.Code
 }
 if run("","",false)!=401||run("Bearer "+strings.Repeat("0",64),"",false)!=401||run("Bearer "+token,"",true)!=401||run("Bearer "+token,"http://foreign.invalid",false)!=403||calls!=0{t.Fatal("unauthorized admitted")}
 if run("Bearer "+token,"",false)!=204||calls!=1{t.Fatal("valid owner denied")}
 p.ExpiresAt=time.Now().Add(-time.Minute).UTC().Format(time.RFC3339);write()
 if run("Bearer "+token,"",false)!=401||calls!=1{t.Fatal("expired admitted")}
 p.ExpiresAt=time.Now().Add(time.Hour).UTC().Format(time.RFC3339);p.TokenSHA256=strings.Repeat("a",64);write()
 if run("Bearer "+token,"",false)!=401||calls!=1{t.Fatal("revoked admitted")}
 if err:=os.Chmod(path,0644);err!=nil{t.Fatal(err)}
 if run("Bearer "+token,"",false)!=503||calls!=1{t.Fatal("unsafe policy admitted")}
 if err:=os.Remove(path);err!=nil{t.Fatal(err)}
 if run("Bearer "+token,"",false)!=503||calls!=1{t.Fatal("unavailable identity admitted")}
}
