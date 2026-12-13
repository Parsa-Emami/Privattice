//go:build linux

package storage_test
import(
 "crypto/sha256"
 "encoding/hex"
 "encoding/json"
 "os"
 "path/filepath"
 "testing"
)
func TestC21FixtureHashes(t *testing.T){
 root:=filepath.Join(repositoryRoot(t),"tests/fixtures/privattice/C21")
 raw,err:=os.ReadFile(filepath.Join(root,"manifest.json"));if err!=nil{t.Fatal(err)}
 var m fixtureManifest;if err:=json.Unmarshal(raw,&m);err!=nil{t.Fatal(err)}
 if m.SchemaVersion!=1||m.License!="Apache-2.0"||m.Provenance.ContainsRealCustomerData||len(m.Fixtures)!=3{t.Fatal("manifest")}
 for _,f:=range m.Fixtures{b,err:=os.ReadFile(filepath.Join(root,filepath.Base(f.Path)));if err!=nil{t.Fatal(err)};d:=sha256.Sum256(b);if f.SHA256!="sha256:"+hex.EncodeToString(d[:])||f.License!="Apache-2.0"{t.Fatal("fixture digest")}}
}
