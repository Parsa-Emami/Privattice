package contracts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

const (
	SchemaVersion             = 1
	APIVersion                = "v1"
	ValidateSnapshotOperation = "validate_inventory_snapshot"
	MaxRequestBytes     int64 = 16 << 20
	MaxEntities               = 10000
	MaxRelationships          = 50000
	MaxValidationErrors       = 100
	MaxValidationDuration     = 2 * time.Second
)

var (
	identifierPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`)
	referencePattern  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$`)
	requestIDPattern  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$`)
	sourceTypePattern = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)
	basisPattern      = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)
)

type Request struct {
	SchemaVersion int              `json:"schema_version"`
	APIVersion    string           `json:"api_version"`
	RequestID     string           `json:"request_id"`
	Operation     string           `json:"operation"`
	Snapshot      InventorySnapshot `json:"snapshot"`
}

type InventorySnapshot struct {
	SchemaVersion int            `json:"schema_version"`
	SnapshotID    string         `json:"snapshot_id"`
	TenantID      string         `json:"tenant_id"`
	Source        Source         `json:"source"`
	ObservedAt    string         `json:"observed_at"`
	Entities      []Entity       `json:"entities"`
	Relationships []Relationship `json:"relationships"`
}

type Source struct {
	SourceID    string `json:"source_id"`
	SourceType  string `json:"source_type"`
	RecordSetID string `json:"record_set_id"`
}

type Entity struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	TenantID    string `json:"tenant_id"`
	DisplayName string `json:"display_name"`
	SourceRef   string `json:"source_ref"`
}

type Relationship struct {
	ID         string      `json:"id"`
	Kind       string      `json:"kind"`
	From       string      `json:"from"`
	To         string      `json:"to"`
	TenantID   string      `json:"tenant_id"`
	Effect     string      `json:"effect"`
	Permission *string     `json:"permission,omitempty"`
	Provenance *Provenance `json:"provenance"`
	Confidence *Confidence `json:"confidence"`
}

type Provenance struct {
	SourceID    string `json:"source_id"`
	RecordRef   string `json:"record_ref"`
	ObservedAt  string `json:"observed_at"`
}

type Confidence struct {
	Score  float64 `json:"score"`
	Label  string  `json:"label"`
	Basis  string  `json:"basis"`
}

// InspectedAssertion retains source evidence, not an authorization decision.
type InspectedAssertion struct {
	ID string `json:"id"`
	Kind string `json:"kind"`
	From string `json:"from"`
	To string `json:"to"`
	TenantID string `json:"tenant_id"`
	Effect string `json:"effect"`
	Permission *string `json:"permission"`
	Provenance Provenance `json:"provenance"`
	Confidence Confidence `json:"confidence"`
	Conflicting bool `json:"conflicting"`
}
type ProvenanceInspection struct {
	Assertions []InspectedAssertion `json:"assertions"`
	ConflictGroupCount int `json:"conflict_group_count"`
	AuthorizationDecision bool `json:"authorization_decision"`
}

type ValidationSummary struct {
	SnapshotID             string `json:"snapshot_id"`
	TenantID               string `json:"tenant_id"`
	EntityCount            int    `json:"entity_count"`
	RelationshipCount      int    `json:"relationship_count"`
	AcceptedForValidation  bool   `json:"accepted_for_validation"`
	Persisted               bool   `json:"persisted"`
	GraphProjectionCreated bool   `json:"graph_projection_created"`
	NormalizedEdgeHash string `json:"normalized_edge_hash,omitempty"`
	ProvenanceInspection *ProvenanceInspection `json:"provenance_inspection,omitempty"`
}

type ValidationError struct {
	Code      string `json:"code"`
	Path      string `json:"path"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

type Limits struct {
	MaxRequestBytes     int64 `json:"max_request_bytes"`
	MaxEntities         int   `json:"max_entities"`
	MaxRelationships    int   `json:"max_relationships"`
	ValidationDeadlineMS int  `json:"validation_deadline_ms"`
	MaxErrors           int   `json:"max_errors"`
}

type Response struct {
	SchemaVersion int                `json:"schema_version"`
	APIVersion    string             `json:"api_version"`
	RequestID     *string            `json:"request_id"`
	Status        string             `json:"status"`
	Result        *ValidationSummary `json:"result"`
	Errors        []ValidationError  `json:"errors"`
	Limits        Limits             `json:"limits"`
}

func DefaultLimits() Limits {
	return Limits{
		MaxRequestBytes:      MaxRequestBytes,
		MaxEntities:          MaxEntities,
		MaxRelationships:     MaxRelationships,
		ValidationDeadlineMS: int(MaxValidationDuration / time.Millisecond),
		MaxErrors:            MaxValidationErrors,
	}
}

func FailureResponse(requestID *string, code, path, message string, retryable bool) Response {
	return Response{
		SchemaVersion: SchemaVersion,
		APIVersion:    APIVersion,
		RequestID:     requestID,
		Status:        "rejected",
		Result:        nil,
		Errors: []ValidationError{{
			Code: code, Path: path, Message: message, Retryable: retryable,
		}},
		Limits: DefaultLimits(),
	}
}


 
// ValidateSnapshot applies the same v1 domain invariants used by the HTTP
// validation endpoint. Storage adapters call it again at their trust boundary
// before any durable side effect.
func ValidateSnapshot(ctx context.Context, snapshot InventorySnapshot) []ValidationError {
	if ctx == nil {
		ctx = context.Background()
	}
	validationContext, cancel := context.WithTimeout(ctx, MaxValidationDuration)
	defer cancel()
	input := Request{
		SchemaVersion: SchemaVersion,
		APIVersion: APIVersion,
		RequestID: "storage-validation",
		Operation: ValidateSnapshotOperation,
		Snapshot: snapshot,
	}
	issues := validateRequest(validationContext, input)
	if err := validationContext.Err(); err != nil {
		return []ValidationError{contextIssue(err)}
	}
	return issues
}

// Process decodes and validates a single request. It never persists data or
// creates a graph projection; acceptance means validation only.
func Process(ctx context.Context, body io.Reader) (Response, int) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return contextFailure(nil, err)
	}
	if body == nil {
		body = strings.NewReader("")
	}

	raw, err := io.ReadAll(io.LimitReader(body, MaxRequestBytes+1))
	if err != nil {
		if contextErr := ctx.Err(); contextErr != nil {
			return contextFailure(nil, contextErr)
		}
		return FailureResponse(nil, "INVALID_JSON", "", "The request body could not be read as JSON.", false), 400
	}
	if int64(len(raw)) > MaxRequestBytes {
		return FailureResponse(nil, "REQUEST_TOO_LARGE", "", "The request exceeds the maximum body size.", false), 413
	}

	var input Request
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		if strings.Contains(err.Error(), "unknown field") {
			return FailureResponse(nil, "UNKNOWN_FIELD", "", "The request contains a field that is not part of schema version 1.", false), 422
		}
		return FailureResponse(nil, "INVALID_JSON", "", "The request body is not one valid JSON object.", false), 400
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return FailureResponse(nil, "INVALID_JSON", "", "The request must contain exactly one JSON object.", false), 400
	}

	var requestID *string
	if requestIDPattern.MatchString(input.RequestID) {
		value := input.RequestID
		requestID = &value
	}

	validationContext, cancel := context.WithTimeout(ctx, MaxValidationDuration)
	defer cancel()
	issues := validateRequest(validationContext, input)
	if err := validationContext.Err(); err != nil {
		return contextFailure(requestID, err)
	}
	if len(issues) > 0 {
		return Response{
			SchemaVersion: SchemaVersion,
			APIVersion:    APIVersion,
			RequestID:     requestID,
			Status:        "rejected",
			Result:        nil,
			Errors:        issues,
			Limits:        DefaultLimits(),
		}, 422
	}

	return Response{
		SchemaVersion: SchemaVersion,
		APIVersion:    APIVersion,
		RequestID:     requestID,
		Status:        "accepted",
		Result: &ValidationSummary{
			SnapshotID:             input.Snapshot.SnapshotID,
			TenantID:               input.Snapshot.TenantID,
			EntityCount:            len(input.Snapshot.Entities),
			RelationshipCount:      len(input.Snapshot.Relationships),
			AcceptedForValidation:  true,
			Persisted:               false,
			GraphProjectionCreated: false,
		},
		Errors: []ValidationError{},
		Limits: DefaultLimits(),
	}, 200
}

func contextFailure(requestID *string, err error) (Response, int) {
	if errors.Is(err, context.DeadlineExceeded) {
		return FailureResponse(requestID, "REQUEST_DEADLINE_EXCEEDED", "", "Validation exceeded its two-second deadline.", true), 408
	}
	return FailureResponse(requestID, "REQUEST_CANCELLED", "", "Validation was cancelled before completion.", true), 408
}

func validateRequest(ctx context.Context, input Request) []ValidationError {
	issues := make([]ValidationError, 0)
	truncated := false
	add := func(code, path, message string) {
		if len(issues) < MaxValidationErrors {
			issues = append(issues, ValidationError{Code: code, Path: path, Message: message, Retryable: false})
			return
		}
		if !truncated {
			issues[MaxValidationErrors-1] = ValidationError{
				Code: "VALIDATION_ERROR_LIMIT_REACHED", Path: "",
				Message: "Validation stopped after the maximum number of reported errors.", Retryable: false,
			}
			truncated = true
		}
	}
	if err := ctx.Err(); err != nil {
		return []ValidationError{contextIssue(err)}
	}
	if input.SchemaVersion != SchemaVersion {
		add("UNSUPPORTED_SCHEMA_VERSION", "/schema_version", "Only request schema_version 1 is supported.")
	}
	if input.APIVersion != APIVersion {
		add("UNSUPPORTED_API_VERSION", "/api_version", "Only API version v1 is supported.")
	}
	if !requestIDPattern.MatchString(input.RequestID) {
		add("REQUEST_ID_INVALID", "/request_id", "request_id must be a non-empty stable ASCII identifier of at most 64 characters.")
	}
	if input.Operation != ValidateSnapshotOperation {
		add("UNSUPPORTED_OPERATION", "/operation", "The requested operation is not supported.")
	}

	snapshot := input.Snapshot
	if snapshot.SchemaVersion != SchemaVersion {
		add("UNSUPPORTED_SNAPSHOT_SCHEMA_VERSION", "/snapshot/schema_version", "Only inventory snapshot schema_version 1 is supported.")
	}
	if !identifierPattern.MatchString(snapshot.SnapshotID) {
		add("SNAPSHOT_ID_INVALID", "/snapshot/snapshot_id", "snapshot_id must be a valid stable identifier.")
	}
	if !identifierPattern.MatchString(snapshot.TenantID) {
		add("TENANT_ID_INVALID", "/snapshot/tenant_id", "tenant_id must be a valid stable identifier.")
	}
	if !identifierPattern.MatchString(snapshot.Source.SourceID) ||
		!sourceTypePattern.MatchString(snapshot.Source.SourceType) ||
		!identifierPattern.MatchString(snapshot.Source.RecordSetID) {
		add("SOURCE_INVALID", "/snapshot/source", "source requires valid source_id, source_type and record_set_id values.")
	}
	snapshotTime, snapshotTimeOK := parseUTCTimestamp(snapshot.ObservedAt)
	if !snapshotTimeOK {
		add("SNAPSHOT_OBSERVED_AT_INVALID", "/snapshot/observed_at", "observed_at must be a valid UTC RFC3339 timestamp ending in Z.")
	}
	if len(snapshot.Entities) == 0 {
		add("SNAPSHOT_ENTITIES_REQUIRED", "/snapshot/entities", "A snapshot must contain at least one entity.")
	}
	if len(snapshot.Entities) > MaxEntities {
		add("SNAPSHOT_ENTITY_LIMIT_EXCEEDED", "/snapshot/entities", "The snapshot exceeds the maximum entity count.")
		return sortedIssues(issues)
	}
	if len(snapshot.Relationships) > MaxRelationships {
		add("SNAPSHOT_RELATIONSHIP_LIMIT_EXCEEDED", "/snapshot/relationships", "The snapshot exceeds the maximum relationship count.")
		return sortedIssues(issues)
	}

	entities := make(map[string]Entity, len(snapshot.Entities))
	for index, entity := range snapshot.Entities {
		if err := ctx.Err(); err != nil {
			return []ValidationError{contextIssue(err)}
		}
		path := "/snapshot/entities/" + itoa(index)
		if !identifierPattern.MatchString(entity.ID) {
			add("ENTITY_ID_INVALID", path+"/id", "Entity id must be a valid stable identifier.")
		} else if _, exists := entities[entity.ID]; exists {
			add("ENTITY_ID_DUPLICATE", path+"/id", "Entity identifiers must be unique within a snapshot.")
		} else {
			entities[entity.ID] = entity
		}
		if entity.Kind != "principal" && entity.Kind != "group" && entity.Kind != "resource" {
			add("ENTITY_KIND_INVALID", path+"/kind", "Entity kind must be principal, group or resource.")
		}
		if entity.TenantID != snapshot.TenantID {
			add("TENANT_SCOPE_MISMATCH", path+"/tenant_id", "Every entity must belong to the snapshot tenant.")
		}
		if !validText(entity.DisplayName, 256) {
			add("ENTITY_DISPLAY_NAME_INVALID", path+"/display_name", "display_name must be non-empty and at most 256 characters.")
		}
		if !referencePattern.MatchString(entity.SourceRef) {
			add("ENTITY_SOURCE_REF_INVALID", path+"/source_ref", "source_ref must be a bounded source record reference.")
		}
	}

	relationshipIDs := make(map[string]struct{}, len(snapshot.Relationships))
	for index, relationship := range snapshot.Relationships {
		if err := ctx.Err(); err != nil {
			return []ValidationError{contextIssue(err)}
		}
		path := "/snapshot/relationships/" + itoa(index)
		if !identifierPattern.MatchString(relationship.ID) {
			add("RELATIONSHIP_ID_INVALID", path+"/id", "Relationship id must be a valid stable identifier.")
		} else if _, exists := relationshipIDs[relationship.ID]; exists {
			add("RELATIONSHIP_ID_DUPLICATE", path+"/id", "Relationship identifiers must be unique within a snapshot.")
		} else {
			relationshipIDs[relationship.ID] = struct{}{}
		}
		if relationship.Kind != "member_of" && relationship.Kind != "grants" {
			add("RELATIONSHIP_KIND_INVALID", path+"/kind", "Relationship kind must be member_of or grants.")
		}
		if !identifierPattern.MatchString(relationship.From) || !identifierPattern.MatchString(relationship.To) {
			add("RELATIONSHIP_ENDPOINT_INVALID", path, "Relationship endpoints must be valid entity identifiers.")
		}
		if relationship.TenantID != snapshot.TenantID {
			add("TENANT_SCOPE_MISMATCH", path+"/tenant_id", "Every relationship must belong to the snapshot tenant.")
		}
		from, fromExists := entities[relationship.From]
		to, toExists := entities[relationship.To]
		if !fromExists || !toExists {
			add("RELATIONSHIP_ENDPOINT_NOT_FOUND", path, "Both relationship endpoints must reference entities in this snapshot.")
		}

		switch relationship.Kind {
		case "member_of":
			if relationship.Effect != "membership" {
				add("RELATIONSHIP_EFFECT_INVALID", path+"/effect", "member_of relationships require effect membership.")
			}
			if relationship.Permission != nil {
				add("RELATIONSHIP_PERMISSION_INVALID", path+"/permission", "member_of relationships must not carry a permission.")
			}
			if fromExists && from.Kind != "principal" && from.Kind != "group" {
				add("RELATIONSHIP_KIND_SEMANTICS_INVALID", path+"/from", "member_of must originate from a principal or group.")
			}
			if toExists && to.Kind != "group" {
				add("RELATIONSHIP_KIND_SEMANTICS_INVALID", path+"/to", "member_of must target a group.")
			}
		case "grants":
			if relationship.Effect != "allow" && relationship.Effect != "deny" {
				add("RELATIONSHIP_EFFECT_INVALID", path+"/effect", "grants relationships require effect allow or deny.")
			}
			if relationship.Permission == nil || !validText(*relationship.Permission, 128) {
				add("RELATIONSHIP_PERMISSION_INVALID", path+"/permission", "grants relationships require a non-empty permission.")
			}
			if fromExists && from.Kind != "principal" && from.Kind != "group" {
				add("RELATIONSHIP_KIND_SEMANTICS_INVALID", path+"/from", "grants must originate from a principal or group.")
			}
			if toExists && to.Kind != "resource" {
				add("RELATIONSHIP_KIND_SEMANTICS_INVALID", path+"/to", "grants must target a resource.")
			}
		}

		if relationship.Provenance == nil {
			add("RELATIONSHIP_PROVENANCE_REQUIRED", path+"/provenance", "Every relationship must retain source provenance.")
		} else {
			if relationship.Provenance.SourceID != snapshot.Source.SourceID {
				add("RELATIONSHIP_PROVENANCE_SOURCE_MISMATCH", path+"/provenance/source_id", "Relationship provenance must bind to the snapshot source_id.")
			}
			if !referencePattern.MatchString(relationship.Provenance.RecordRef) {
				add("RELATIONSHIP_PROVENANCE_INVALID", path+"/provenance/record_ref", "record_ref must be a bounded source record reference.")
			}
			provenanceTime, ok := parseUTCTimestamp(relationship.Provenance.ObservedAt)
			if !ok || (snapshotTimeOK && provenanceTime.After(snapshotTime)) {
				add("RELATIONSHIP_PROVENANCE_INVALID", path+"/provenance/observed_at", "Provenance observed_at must be valid UTC and no later than the snapshot.")
			}
		}
		if relationship.Confidence == nil {
			add("RELATIONSHIP_CONFIDENCE_REQUIRED", path+"/confidence", "Every relationship must include a confidence record.")
		} else {
			confidence := relationship.Confidence
			if math.IsNaN(confidence.Score) || math.IsInf(confidence.Score, 0) || confidence.Score < 0 || confidence.Score > 1 {
				add("RELATIONSHIP_CONFIDENCE_INVALID", path+"/confidence/score", "Confidence score must be a finite number from 0 through 1.")
			}
			if confidence.Label != "observed" && confidence.Label != "inferred" && confidence.Label != "derived" {
				add("RELATIONSHIP_CONFIDENCE_INVALID", path+"/confidence/label", "Confidence label must be observed, inferred or derived.")
			}
			if !basisPattern.MatchString(confidence.Basis) {
				add("RELATIONSHIP_CONFIDENCE_INVALID", path+"/confidence/basis", "Confidence basis must be a bounded stable identifier.")
			}
		}
	}
	return sortedIssues(issues)
}

func contextIssue(err error) ValidationError {
	if errors.Is(err, context.DeadlineExceeded) {
		return ValidationError{Code: "REQUEST_DEADLINE_EXCEEDED", Path: "", Message: "Validation exceeded its two-second deadline.", Retryable: true}
	}
	return ValidationError{Code: "REQUEST_CANCELLED", Path: "", Message: "Validation was cancelled before completion.", Retryable: true}
}

func sortedIssues(issues []ValidationError) []ValidationError {
	sort.SliceStable(issues, func(i, j int) bool {
		if issues[i].Path == issues[j].Path {
			return issues[i].Code < issues[j].Code
		}
		return issues[i].Path < issues[j].Path
	})
	if len(issues) > MaxValidationErrors {
		issues = issues[:MaxValidationErrors]
		issues[len(issues)-1] = ValidationError{
			Code: "VALIDATION_ERROR_LIMIT_REACHED", Path: "",
			Message: "Validation stopped after the maximum number of reported errors.", Retryable: false,
		}
	}
	return issues
}

func parseUTCTimestamp(value string) (time.Time, bool) {
	if !strings.HasSuffix(value, "Z") {
		return time.Time{}, false
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	return parsed, err == nil
}

func validText(value string, maxRunes int) bool {
	if strings.TrimSpace(value) == "" || len([]rune(value)) > maxRunes {
		return false
	}
	for _, character := range value {
		if unicode.IsControl(character) {
			return false
		}
	}
	return true
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	var buffer [20]byte
	index := len(buffer)
	for value > 0 {
		index--
		buffer[index] = byte('0' + value%10)
		value /= 10
	}
	return string(buffer[index:])
}
