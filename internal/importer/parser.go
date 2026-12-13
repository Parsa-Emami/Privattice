// Package importer validates versioned inventory JSON before it can become authority.
package importer

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strings"
	"unicode/utf8"

	"github.com/Parsa-Emami/Privattice/internal/contracts"
	"github.com/Parsa-Emami/Privattice/internal/inventory"
)

const MaxSnapshotBytes int64 = 15 << 20
const maxDepth = 64

type Issue struct { Code, Path, Message string }
func (e *Issue) Error() string { return e.Code + ": " + e.Message }
func issue(code,path,message string) *Issue { return &Issue{code,path,message} }

func contextIssue(ctx context.Context) *Issue {
	if errors.Is(ctx.Err(),context.DeadlineExceeded) { return issue("REQUEST_DEADLINE_EXCEEDED","","Inventory parsing deadline exceeded.") }
	return issue("REQUEST_CANCELLED","","Inventory parsing cancelled.")
}

// CheckJSON requires exact case-sensitive JSON column names, unique keys and
// required columns from the typed v1 contract; no generic map is authoritative.
func CheckJSON(ctx context.Context, raw []byte, model any) *Issue {
	if ctx == nil { ctx = context.Background() }
	if ctx.Err() != nil { return contextIssue(ctx) }
	if !utf8.Valid(raw) { return issue("INVALID_JSON","","Input must be valid UTF-8 JSON.") }
	d := json.NewDecoder(bytes.NewReader(raw)); d.UseNumber()
	var walk func(reflect.Type,string,int) *Issue
	walk = func(typ reflect.Type,path string,depth int) *Issue {
		if ctx.Err()!=nil { return contextIssue(ctx) }
		if depth > maxDepth { return issue("JSON_DEPTH_EXCEEDED",path,"JSON nesting exceeds supported depth.") }
		token,err:=d.Token()
		if err!=nil { return issue("INVALID_JSON",path,"Input must contain valid JSON.") }
		if typ.Kind()==reflect.Pointer {
			if token==nil { return nil }
			typ=typ.Elem()
		}
		switch typ.Kind() {
		case reflect.Struct:
			if token!=json.Delim('{') { return issue("INVALID_JSON",path,"Expected a JSON object.") }
			fields:=map[string]reflect.StructField{}
			for i:=0;i<typ.NumField();i++ { f:=typ.Field(i); name:=strings.Split(f.Tag.Get("json"),",")[0]; if name!="" && name!="-" {fields[name]=f} }
			seen:=map[string]bool{}
			for d.More() {
				keyToken,err:=d.Token(); key,ok:=keyToken.(string)
				if err!=nil || !ok { return issue("INVALID_JSON",path,"Invalid object key.") }
				// Never echo untrusted field names in an error.
				if seen[key] { return issue("DUPLICATE_JSON_KEY",path,"Duplicate JSON column.") }
				f,ok:=fields[key]; if !ok { return issue("UNKNOWN_FIELD",path,"Unsupported JSON column in schema v1.") }
				seen[key]=true
				if e:=walk(f.Type,path+"/"+key,depth+1); e!=nil {return e}
			}
			end,err:=d.Token(); if err!=nil || end!=json.Delim('}') {return issue("INVALID_JSON",path,"Invalid object termination.")}
			for i:=0;i<typ.NumField();i++ {
				f:=typ.Field(i); tag:=f.Tag.Get("json"); key:=strings.Split(tag,",")[0]
				if key!="" && key!="-" && !strings.Contains(tag,",omitempty") && !seen[key] {return issue("IMPORT_REQUIRED_COLUMN",path+"/"+key,"Required JSON column is missing.")}
			}
		case reflect.Slice:
			if token!=json.Delim('[') {return issue("INVALID_JSON",path,"Expected a JSON array.")}
			for i:=0;d.More();i++ {if e:=walk(typ.Elem(),fmt.Sprintf("%s/%d",path,i),depth+1);e!=nil{return e}}
			end,err:=d.Token();if err!=nil || end!=json.Delim(']'){return issue("INVALID_JSON",path,"Invalid array termination.")}
		case reflect.String:
			if _,ok:=token.(string);!ok{return issue("INVALID_JSON",path,"Expected a JSON string.")}
		case reflect.Int,reflect.Float64:
			if _,ok:=token.(json.Number);!ok{return issue("INVALID_JSON",path,"Expected a JSON number.")}
		default:
			return issue("INVALID_JSON",path,"Unsupported typed column.")
		}
		return nil
	}
	if model==nil {return issue("INVALID_JSON","","Missing typed model.")}
	if e:=walk(reflect.TypeOf(model),"",0); e!=nil{return e}
	if _,err:=d.Token();err!=io.EOF{return issue("INVALID_JSON","","Input must contain exactly one JSON object.")}
	return nil
}

// ValidateSource limits v1 to repository fixtures and portable inventory
// exports. Source references are opaque logical record identifiers, not paths.
func ValidateSource(snapshot contracts.InventorySnapshot) []contracts.ValidationError {
	var issues []contracts.ValidationError
	add:=func(code,path,msg string){issues=append(issues,contracts.ValidationError{Code:code,Path:path,Message:msg})}
	if snapshot.Source.SourceType!="repository_fixture" && snapshot.Source.SourceType!="inventory_export" {
		add("IMPORT_SOURCE_TYPE_UNSUPPORTED","/snapshot/source/source_type","Only repository_fixture and inventory_export sources are supported by the v1 importer.")
	}
	unsafe:=func(s string)bool{
		if strings.HasPrefix(s,"/") || strings.ContainsAny(s,"\\%") {return true}
		for _,part:=range strings.Split(s,"/"){if part=="."||part==".."{return true}}
		return false
	}
	for i,e:=range snapshot.Entities {
		if unsafe(e.SourceRef){add("IMPORT_REFERENCE_UNSAFE",fmt.Sprintf("/snapshot/entities/%d/source_ref",i),"Source reference must not be a filesystem traversal.");break}
	}
	for i,e:=range snapshot.Relationships {
		if e.Provenance!=nil && unsafe(e.Provenance.RecordRef){add("IMPORT_REFERENCE_UNSAFE",fmt.Sprintf("/snapshot/relationships/%d/provenance/record_ref",i),"Provenance reference must not be a filesystem traversal.");break}
	}
	return issues
}

type checkedReader struct { ctx context.Context; r io.Reader }
func (r checkedReader) Read(p []byte)(int,error){if err:=r.ctx.Err();err!=nil{return 0,err};return r.r.Read(p)}

// Parse consumes bytes only. It never opens a path, creates a graph, or writes
// storage. The caller must use the C05 commit boundary to persist a snapshot.
func Parse(ctx context.Context, input io.Reader)(contracts.InventorySnapshot,[]contracts.ValidationError){
	var snapshot contracts.InventorySnapshot
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
	failure:=func(e *Issue)(contracts.InventorySnapshot,[]contracts.ValidationError){
		return contracts.InventorySnapshot{},[]contracts.ValidationError{{Code:e.Code,Path:e.Path,Message:e.Message,Retryable:e.Code=="REQUEST_CANCELLED"||e.Code=="REQUEST_DEADLINE_EXCEEDED"}}
	}
	if ctx.Err()!=nil{return failure(contextIssue(ctx))}
	if input==nil{return failure(issue("INVALID_JSON","","Missing input."))}
	raw,err:=io.ReadAll(io.LimitReader(checkedReader{ctx,input},MaxSnapshotBytes+1))
	if ctx.Err()!=nil{return failure(contextIssue(ctx))}
	if err!=nil{return failure(issue("INVALID_JSON","","Input could not be read."))}
	if int64(len(raw))>MaxSnapshotBytes{return failure(issue("REQUEST_TOO_LARGE","","Inventory exceeds the supported size."))}
	if e:=CheckJSON(ctx,raw,snapshot);e!=nil{return failure(e)}
	if err:=json.Unmarshal(raw,&snapshot);err!=nil{return failure(issue("INVALID_JSON","","Invalid typed inventory."))}
	if errors:=contracts.ValidateSnapshot(ctx,snapshot);len(errors)>0{return contracts.InventorySnapshot{},errors}
	if errors:=ValidateSource(snapshot);len(errors)>0{return contracts.InventorySnapshot{},errors}
	if ctx.Err()!=nil{return failure(contextIssue(ctx))}
	return snapshot,nil
}

// Process preserves the C04 response contract while applying the strict C07
// parser before an accepted validation result reaches the browser.
func Process(ctx context.Context, body io.Reader)(contracts.Response,int){
	if ctx==nil{ctx=context.Background()}
	ctx,cancel:=context.WithTimeout(ctx,contracts.MaxValidationDuration);defer cancel()
	if body==nil{body=strings.NewReader("")}
	raw,err:=io.ReadAll(io.LimitReader(checkedReader{ctx,body},contracts.MaxRequestBytes+1))
	if ctx.Err()!=nil{e:=contextIssue(ctx);return contracts.FailureResponse(nil,e.Code,e.Path,e.Message,true),408}
	if err!=nil{return contracts.FailureResponse(nil,"INVALID_JSON","","Request could not be read.",false),400}
	response,status:=contracts.Process(ctx,bytes.NewReader(raw))
	if status!=200{return response,status}
	if e:=CheckJSON(ctx,raw,contracts.Request{});e!=nil{
		retry:=e.Code=="REQUEST_CANCELLED"||e.Code=="REQUEST_DEADLINE_EXCEEDED"
		if retry{return contracts.FailureResponse(response.RequestID,e.Code,e.Path,e.Message,true),408}
		return contracts.FailureResponse(response.RequestID,e.Code,e.Path,e.Message,false),422
	}
	var envelope struct{Snapshot json.RawMessage `json:"snapshot"`}
	if err:=json.Unmarshal(raw,&envelope);err!=nil{return contracts.FailureResponse(response.RequestID,"INVALID_JSON","","Invalid inventory.",false),400}
	snapshot,issues:=Parse(ctx,bytes.NewReader(envelope.Snapshot))
	if len(issues)>0{
		response.Status="rejected";response.Result=nil;response.Errors=issues
		if issues[0].Retryable{return response,408}
		if issues[0].Code=="REQUEST_TOO_LARGE"{return response,413}
		return response,422
	}
	normalized,inspection,issues:=inventory.NormalizeAndInspect(ctx,snapshot)
	if len(issues)>0{
		response.Status="rejected";response.Result=nil;response.Errors=issues
		if issues[0].Retryable{return response,408}
		return response,422
	}
	response.Result.NormalizedEdgeHash=normalized.EdgeSetHash
	response.Result.ProvenanceInspection=&inspection
	return response,status
}
