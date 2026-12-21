/*
Copyright (c) 2026 Red Hat Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the
License. You may obtain a copy of the License at

  http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the
specific language governing permissions and limitations under the License.
*/

package m360

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/osac-project/osac/fulfillment-service/internal/billing"
)

const healthCheckTimeout = 3 * time.Second

// M360 wire shapes for accounts live here so a change in the provider contract touches one place.
type account struct {
	ID                string     `json:"Id"`
	Name              string     `json:"Name"`
	ExternalID        string     `json:"ExternalId"`
	StatusRef         *statusRef `json:"Status__r"`
	ApprovalStatusRef *statusRef `json:"ApprovalStatus__r"`
}

// statusRef is the readable side of Status and ApprovalStatus, whose own values are UUIDs or null.
type statusRef struct {
	Name string `json:"Name"`
}

// name is the readable status text, empty when the reference is null.
func (r *statusRef) name() string {
	if r == nil {
		return ""
	}
	return r.Name
}

// normalize maps a wire account to billing.Account and records unreadable fields.
func (a account) normalize(malformedFields []string) billing.Account {
	rawStatus := a.StatusRef.name()
	approvalStatus := a.ApprovalStatusRef.name()
	result := billing.Account{
		Ref:            billing.NewAccountRef(a.ID),
		Name:           a.Name,
		ExternalID:     a.ExternalID,
		State:          mapState(rawStatus, approvalStatus),
		RawStatus:      rawStatus,
		ApprovalStatus: approvalStatus,
		// M360's AccountRecord has no currency field, so BaseCurrency stays empty rather than being invented.
	}
	if len(malformedFields) == 0 {
		return result
	}
	otherFields := make([]string, 0, len(malformedFields))
	missingID := false
	for _, field := range malformedFields {
		if field == "Id" {
			missingID = true
			continue
		}
		otherFields = append(otherFields, field)
	}
	message := ""
	code := billing.ProblemMalformedField
	if missingID {
		code = billing.ProblemMissingProviderID
		message = "provider account Id is missing or unreadable"
		if len(otherFields) > 0 {
			message += "; provider fields could not be read: " + strings.Join(otherFields, ", ")
		}
	} else {
		message = "provider fields could not be read: " + strings.Join(otherFields, ", ")
	}
	result.Problem = &billing.AccountProblem{Code: code, Message: message}
	return result
}

// decodeAccount reads known fields independently so one malformed value cannot discard readable carriers.
func decodeAccount(raw json.RawMessage) (account, []string) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return account{}, []string{"Id"}
	}

	var result account
	var malformed []string
	if value, ok := fields["Id"]; !ok || !readProviderString(value, &result.ID) || result.ID == "" {
		result.ID = ""
		malformed = append(malformed, "Id")
	}
	readScalar := func(field string, target *string) {
		value, ok := fields[field]
		if !ok || isJSONNull(value) {
			return
		}
		if !readProviderString(value, target) {
			malformed = append(malformed, field)
			*target = ""
		}
	}
	readScalar("Name", &result.Name)
	readScalar("ExternalId", &result.ExternalID)
	if value, ok := fields["Status__r"]; ok && !isJSONNull(value) {
		status, valid := decodeStatusRef(value)
		if !valid {
			malformed = append(malformed, "Status__r")
		} else {
			result.StatusRef = status
		}
	}
	if value, ok := fields["ApprovalStatus__r"]; ok && !isJSONNull(value) {
		status, valid := decodeStatusRef(value)
		if !valid {
			malformed = append(malformed, "ApprovalStatus__r")
		} else {
			result.ApprovalStatusRef = status
		}
	}
	return result, malformed
}

func decodeStatusRef(raw json.RawMessage) (*statusRef, bool) {
	var fields map[string]json.RawMessage
	if !utf8.Valid(raw) || json.Unmarshal(raw, &fields) != nil || fields == nil {
		return nil, false
	}
	value, ok := fields["Name"]
	if !ok {
		return nil, false
	}
	var name string
	if !readProviderString(value, &name) {
		return nil, false
	}
	return &statusRef{Name: name}, true
}

func readProviderString(raw json.RawMessage, value *string) bool {
	if !utf8.Valid(raw) || isJSONNull(raw) || json.Unmarshal(raw, value) != nil {
		return false
	}
	return billing.RepresentableProviderString(*value)
}

func isJSONNull(raw json.RawMessage) bool { return strings.TrimSpace(string(raw)) == "null" }

// statusSignal and approvalSignal are the only M360 Status__r/ApprovalStatus__r values recognized as active or
// inactive; every other value, including empty or null, is neutral. Mapping the native shape onto OSAC's state is
// this adapter's responsibility.
//
// ASSUMPTION (flagged for review): the exact M360 picklist values are undocumented. The literals below come from
// this adapter's test fixtures and must be verified against the real picklist before production.
var statusSignal = map[string]billing.AccountState{
	"Active":   billing.AccountActive,
	"Inactive": billing.AccountInactive,
}

var approvalSignal = map[string]billing.AccountState{
	"Approved": billing.AccountActive,
	"Rejected": billing.AccountInactive,
}

// mapState normalizes M360's Status and ApprovalStatus to ACTIVE, INACTIVE, or UNKNOWN. ACTIVE requires both
// signals to agree; any INACTIVE signal wins; every other combination is UNKNOWN.
func mapState(rawStatus, approvalStatus string) billing.AccountState {
	status := statusSignal[rawStatus]
	approval := approvalSignal[approvalStatus]
	switch {
	case status == billing.AccountInactive || approval == billing.AccountInactive:
		return billing.AccountInactive
	case status == billing.AccountActive && approval == billing.AccountActive:
		return billing.AccountActive
	default:
		return billing.AccountUnknown
	}
}

// ListAccounts implements billing.Adapter.
func (a *adapter) ListAccounts(ctx context.Context, filter billing.AccountFilter, page billing.Page) (billing.AccountPage, error) {
	const op = "ListAccounts"
	size := page.Size
	if size <= 0 || size > maxPageSize {
		size = maxPageSize
	}
	query := url.Values{"size": {strconv.Itoa(size)}}
	if page.Token != "" {
		query.Set("page", page.Token)
	}
	// q is a case-insensitive substring search over name, number and externalId, so it only narrows the
	// candidates; the exact match below is what decides.
	switch {
	case filter.ExternalID != "":
		query.Set("q", filter.ExternalID)
	case filter.Name != "":
		query.Set("q", filter.Name)
	}
	var resp envelope[pageData[json.RawMessage]]
	if err := a.client.getDiscovery(ctx, op, "/accounts", query, &resp); err != nil {
		return billing.AccountPage{}, err
	}
	// A native page larger than the effective requested size violates the provider contract and is rejected before
	// any item is normalized or filtered, so the exact-match filter cannot hide an already-buffered oversized page.
	if len(resp.Data.Content) > size {
		return billing.AccountPage{}, &billing.Error{Reason: billing.ReasonMalformed, Op: op}
	}
	result := billing.AccountPage{Accounts: make([]billing.Account, 0, len(resp.Data.Content)), Next: resp.Data.next()}
	for _, item := range resp.Data.Content {
		wire, malformedFields := decodeAccount(item)
		acct := wire.normalize(malformedFields)
		if (filter.ExternalID == "" || acct.ExternalID == filter.ExternalID) &&
			(filter.Name == "" || acct.Name == filter.Name) {
			result.Accounts = append(result.Accounts, acct)
		}
	}
	return result, nil
}

// GetAccount implements billing.Adapter.
func (a *adapter) GetAccount(ctx context.Context, ref billing.AccountRef) (billing.Account, error) {
	const op = "GetAccount"
	var resp envelope[json.RawMessage]
	if err := a.client.getDiscovery(ctx, op, "/accounts/"+url.PathEscape(ref.ID()), nil, &resp); err != nil {
		return billing.Account{}, notFoundOn404(op, err)
	}
	wire, malformedFields := decodeAccount(*resp.Data)
	acct := wire.normalize(malformedFields)
	if acct.Problem != nil {
		detail := billing.DetailMalformedField
		if acct.Problem.Code == billing.ProblemMissingProviderID {
			detail = billing.DetailMissingIdentity
		}
		return billing.Account{}, &billing.Error{Reason: billing.ReasonMalformed, Op: op, Detail: detail}
	}
	if acct.Ref != ref {
		return billing.Account{}, &billing.Error{Reason: billing.ReasonMalformed, Op: op}
	}
	return acct, nil
}

// CorrelationValue implements billing.Adapter.
func (a *adapter) CorrelationValue(ctx context.Context, ref billing.AccountRef) (string, bool, error) {
	acct, err := a.GetAccount(ctx, ref)
	if err != nil {
		return "", false, err
	}
	return acct.ExternalID, acct.ExternalID != "", nil
}

// HealthCheck implements billing.Adapter with one bounded discovery read.
// The response is decoded into an envelope so a 2xx failure body is rejected.
func (a *adapter) HealthCheck(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, healthCheckTimeout)
	defer cancel()
	query := url.Values{"size": {"1"}}
	var resp envelope[pageData[json.RawMessage]]
	return a.client.getDiscovery(ctx, "HealthCheck", "/accounts", query, &resp)
}
