package contracts

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func fixtureBytes(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("../../tests/fixtures/privattice/C04/" + name)
	if err != nil {
		t.Fatalf("read fixture %s: %v", name, err)
	}
	if name == "request-malformed.json" {
		var malformed string
		if err := json.Unmarshal(data, &malformed); err != nil {
			t.Fatalf("decode malformed request fixture: %v", err)
		}
		return []byte(malformed)
	}
	return data
}

func issueCodes(response Response) map[string]bool {
	codes := make(map[string]bool, len(response.Errors))
	for _, issue := range response.Errors {
		codes[issue.Code] = true
	}
	return codes
}

func TestPositiveSnapshotFixtureIsAcceptedForValidationOnly(t *testing.T) {
	response, status := Process(context.Background(), strings.NewReader(string(fixtureBytes(t, "request-positive.json"))))
	if status != 200 || response.Status != "accepted" || response.Result == nil {
		t.Fatalf("unexpected positive result: status=%d response=%#v", status, response)
	}
	if response.Result.EntityCount != 3 || response.Result.RelationshipCount != 2 {
		t.Fatalf("unexpected counts: %#v", response.Result)
	}
	if !response.Result.AcceptedForValidation || response.Result.Persisted || response.Result.GraphProjectionCreated {
		t.Fatalf("validation must not persist or build a graph: %#v", response.Result)
	}
}

func TestNegativeSnapshotFixtureReturnsStableErrors(t *testing.T) {
	response, status := Process(context.Background(), strings.NewReader(string(fixtureBytes(t, "request-negative.json"))))
	codes := issueCodes(response)
	if status != 422 || response.Status != "rejected" || !codes["RELATIONSHIP_PROVENANCE_REQUIRED"] || !codes["RELATIONSHIP_ENDPOINT_NOT_FOUND"] {
		t.Fatalf("unexpected negative result: status=%d response=%#v", status, response)
	}
}

func TestCompatibilityAndSemanticFixtures(t *testing.T) {
	cases := []struct {
		file string
		code string
	}{
		{"request-unsupported-version.json", "UNSUPPORTED_SCHEMA_VERSION"},
		{"request-invalid-request-id.json", "REQUEST_ID_INVALID"},
		{"request-unsupported-api.json", "UNSUPPORTED_API_VERSION"},
		{"request-tenant-mismatch.json", "TENANT_SCOPE_MISMATCH"},
		{"request-duplicate-entity.json", "ENTITY_ID_DUPLICATE"},
		{"request-unknown-field.json", "UNKNOWN_FIELD"},
		{"request-malformed.json", "INVALID_JSON"},
		{"request-provenance-source-mismatch.json", "RELATIONSHIP_PROVENANCE_SOURCE_MISMATCH"},
		{"request-confidence-invalid.json", "RELATIONSHIP_CONFIDENCE_INVALID"},
	}
	for _, item := range cases {
		t.Run(item.file, func(t *testing.T) {
			response, status := Process(context.Background(), strings.NewReader(string(fixtureBytes(t, item.file))))
			if status < 400 || !issueCodes(response)[item.code] {
				t.Fatalf("expected %s; status=%d response=%#v", item.code, status, response)
			}
		})
	}
}

func TestRequestBodyLimitIsEnforced(t *testing.T) {
	body := strings.NewReader(strings.Repeat(" ", int(MaxRequestBytes+1)))
	response, status := Process(context.Background(), body)
	if status != 413 || !issueCodes(response)["REQUEST_TOO_LARGE"] {
		t.Fatalf("expected request size rejection; status=%d response=%#v", status, response)
	}
}

func TestEntityAndRelationshipLimitsAreEnforced(t *testing.T) {
	positive := fixtureBytes(t, "request-positive.json")
	var request Request
	if err := json.Unmarshal(positive, &request); err != nil {
		t.Fatal(err)
	}
	request.Snapshot.Entities = make([]Entity, MaxEntities+1)
	raw, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	response, status := Process(context.Background(), strings.NewReader(string(raw)))
	if status != 422 || !issueCodes(response)["SNAPSHOT_ENTITY_LIMIT_EXCEEDED"] {
		t.Fatalf("expected entity limit rejection; status=%d response=%#v", status, response)
	}

	request.Snapshot.Entities = []Entity{{ID: "principal:a", Kind: "principal", TenantID: request.Snapshot.TenantID, DisplayName: "A", SourceRef: "users/a"}}
	request.Snapshot.Relationships = make([]Relationship, MaxRelationships+1)
	raw, err = json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	response, status = Process(context.Background(), strings.NewReader(string(raw)))
	if status != 422 || !issueCodes(response)["SNAPSHOT_RELATIONSHIP_LIMIT_EXCEEDED"] {
		t.Fatalf("expected relationship limit rejection; status=%d response=%#v", status, response)
	}
}

func TestValidationErrorLimitIsEnforced(t *testing.T) {
	var request Request
	if err := json.Unmarshal(fixtureBytes(t, "request-positive.json"), &request); err != nil {
		t.Fatal(err)
	}
	request.Snapshot.Entities = make([]Entity, 30)
	raw, err := json.Marshal(request)
	if err != nil {
		t.Fatal(err)
	}
	response, status := Process(context.Background(), strings.NewReader(string(raw)))
	if status != 422 || len(response.Errors) != MaxValidationErrors || !issueCodes(response)["VALIDATION_ERROR_LIMIT_REACHED"] {
		t.Fatalf("expected capped errors with truncation marker; status=%d count=%d response=%#v", status, len(response.Errors), response)
	}
}

func TestCancellationAndDeadlineAreTypedAndRetryable(t *testing.T) {
	body := strings.NewReader(string(fixtureBytes(t, "request-positive.json")))
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	response, status := Process(cancelled, body)
	if status != 408 || !issueCodes(response)["REQUEST_CANCELLED"] || !response.Errors[0].Retryable {
		t.Fatalf("expected typed cancellation; status=%d response=%#v", status, response)
	}

	expired, expire := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer expire()
	response, status = Process(expired, strings.NewReader(string(fixtureBytes(t, "request-positive.json"))))
	if status != 408 || !issueCodes(response)["REQUEST_DEADLINE_EXCEEDED"] {
		t.Fatalf("expected typed deadline; status=%d response=%#v", status, response)
	}
}
