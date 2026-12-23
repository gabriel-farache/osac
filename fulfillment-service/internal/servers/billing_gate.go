/*
Copyright (c) 2026 Red Hat Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the
License. You may obtain a copy of the License at

  http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific
language governing permissions and limitations under the License.
*/

package servers

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/osac-project/osac/fulfillment-service/internal/auth"
	"github.com/osac-project/osac/fulfillment-service/internal/billing"
	"github.com/osac-project/osac/fulfillment-service/internal/billing/pricing"
	"github.com/osac-project/osac/fulfillment-service/internal/database/dao"
	privatev1 "github.com/osac-project/osac/proto/gen/osac/private/v1"
	"google.golang.org/protobuf/types/known/fieldmaskpb"
)

// M360 permits four 10-second attempts with at most three retries and about 700ms of backoff; a minute leaves margin.
const billingCoverageCheckDeadline = time.Minute

const maxConcurrentBillingCoverageChecks = 2

// BillingOutagePolicy decides whether a provider outage stops a billing-gated write. A coverage gap, an ambiguous rate
// and a non-connected or inactive account stop the write under every policy.
type BillingOutagePolicy int

const (
	// FailClosedOnOutage rejects the write when the provider cannot confirm coverage.
	FailClosedOnOutage BillingOutagePolicy = iota
	// AllowOnOutage lets the write proceed and logs a warning when the provider cannot confirm coverage.
	AllowOnOutage
)

// BillingCoverageGate checks against fresh provider rates that a tenant's billing account covers the metered
// components of a configuration. It never reads a cached price.
type BillingCoverageGate struct {
	logger      *slog.Logger
	provider    *billing.Provider
	attribution *TenantBillingAttribution
	checkSem    chan struct{}
}

// BillingCoverageGateBuilder collects the dependencies of the coverage gate. Build checks that each mandatory one is set.
type BillingCoverageGateBuilder struct {
	logger            *slog.Logger
	provider          *billing.Provider
	metricsRegisterer prometheus.Registerer
}

// NewBillingCoverageGate returns a builder for the coverage gate.
func NewBillingCoverageGate() *BillingCoverageGateBuilder {
	return &BillingCoverageGateBuilder{}
}

// SetLogger sets the logger. This is mandatory.
func (b *BillingCoverageGateBuilder) SetLogger(value *slog.Logger) *BillingCoverageGateBuilder {
	b.logger = value
	return b
}

// SetProvider sets the billing provider. This is mandatory.
func (b *BillingCoverageGateBuilder) SetProvider(value *billing.Provider) *BillingCoverageGateBuilder {
	b.provider = value
	return b
}

// SetMetricsRegisterer sets the registerer used by the underlying DAOs.
func (b *BillingCoverageGateBuilder) SetMetricsRegisterer(value prometheus.Registerer) *BillingCoverageGateBuilder {
	b.metricsRegisterer = value
	return b
}

// Build validates the mandatory dependencies and returns the configured gate.
func (b *BillingCoverageGateBuilder) Build() (*BillingCoverageGate, error) {
	if b.logger == nil {
		return nil, errors.New("logger is mandatory")
	}
	if b.provider == nil {
		return nil, errors.New("provider is mandatory")
	}
	attribution, err := newTenantBillingAttributionFor(b.logger, b.metricsRegisterer)
	if err != nil {
		return nil, err
	}
	return &BillingCoverageGate{
		logger:      b.logger,
		provider:    b.provider,
		attribution: attribution,
		checkSem:    make(chan struct{}, maxConcurrentBillingCoverageChecks),
	}, nil
}

// Check returns nil when tenantID may take a write whose configuration uses components. The shared and system tenants,
// a disabled provider and a configuration without metered components are not checked, and make no provider call.
// Otherwise a refusal is FAILED_PRECONDITION whose message and ErrorInfo reason are the stable reason code. requestID
// is logged only when the policy allows an outage.
func (g *BillingCoverageGate) Check(ctx context.Context, requestID, tenantID string,
	components []pricing.ComponentRequest, policy BillingOutagePolicy) error {
	if !billingCoverageCheckRequired(g, tenantID, true, components) {
		return nil
	}
	checkCtx, cancel := context.WithTimeout(ctx, billingCoverageCheckDeadline)
	defer cancel()
	select {
	case g.checkSem <- struct{}{}:
		defer func() { <-g.checkSem }()
	default:
		return billingFailure(codes.FailedPrecondition, pricing.ReasonCoverageUnavailable, pricing.ReasonCoverageUnavailable)
	}
	_, account, err := g.attribution.ConnectedActiveAccount(checkCtx, tenantID)
	if err != nil {
		return status.Error(codes.Internal, "failed to resolve tenant billing account")
	}
	gateStatus := pricing.GateStatus{ProviderKey: g.provider.Key(), Configured: true}
	var request pricing.Request
	if account != nil {
		gateStatus.AssignmentConnected = true
		gateStatus.AccountState = assignmentAccountState(account)
		request = pricing.Request{
			Account:    billing.NewAccountRef(account.GetStatus().GetProviderAccountReference()),
			Currency:   account.GetStatus().GetBaseCurrency(),
			Components: components,
		}
	}
	adapter, err := g.provider.Adapter()
	if err != nil {
		adapter = nil
	}
	availability, err := pricing.NewResolver(adapter).ResolveAvailability(checkCtx, gateStatus, request)
	if err != nil {
		return status.Error(codes.Internal, "failed to evaluate billing coverage")
	}
	switch {
	case availability.Outcome == pricing.OutcomeCurrentComplete:
		return nil
	case availability.Outcome == pricing.OutcomeOutage && policy == AllowOnOutage:
		pricing.WarnOutage(ctx, g.logger, requestID, availability)
		return nil
	case availability.Outcome == pricing.OutcomeOutage:
		return billingFailure(codes.FailedPrecondition,
			pricing.ReasonCoverageUnavailable, pricing.ReasonCoverageUnavailable)
	}
	return billingFailure(codes.FailedPrecondition, availability.Reason, availability.Reason)
}

func billingCoverageInputFingerprint(tenantID string, gateRequired bool,
	components []pricing.ComponentRequest) [32]byte {
	encoded, _ := json.Marshal(struct {
		TenantID     string
		GateRequired bool
		Components   []pricing.ComponentRequest
	}{TenantID: tenantID, GateRequired: gateRequired, Components: components})
	return sha256.Sum256(encoded)
}

func billingCoverageCheckRequired(gate *BillingCoverageGate, tenantID string, gateRequired bool,
	components []pricing.ComponentRequest) bool {
	return gateRequired && !isReservedBillingTenant(tenantID) && len(components) > 0 && gate.provider.IsConfigured()
}

// billingGateReferenceName performs an unlocked lookup so the gate uses the canonical billable name without holding
// a dependency lock across provider I/O.
func billingGateReferenceName[O referenceResource](ctx context.Context, resourceDao *dao.GenericDAO[O],
	ownerScope referenceScope, ref fullResourceReference, kind, source string, notFoundCode codes.Code) (string, error) {
	if ref.GetName() != "" || ref.GetId() == "" {
		return ref.GetName(), nil
	}
	resolved, err := resolveFullResourceReference(ctx, resourceDao, ownerScope, ref, kind, source, notFoundCode)
	if err != nil {
		return "", err
	}
	return resolved.GetMetadata().GetName(), nil
}

func checkCatalogPublishBillingCoverage(ctx context.Context, gate *BillingCoverageGate, tenantID string,
	publishing bool, components []pricing.ComponentRequest) ([32]byte, bool, error) {
	return checkBillingCoverage(ctx, gate, "", tenantID, publishing, components, FailClosedOnOutage)
}

func verifyCatalogPublishBillingCoverage(gate *BillingCoverageGate, checkedFingerprint [32]byte, checked bool, tenantID string,
	publishing bool, components []pricing.ComponentRequest) error {
	return verifyBillingCoverage(gate, checkedFingerprint, checked, tenantID, publishing, components)
}

func checkBillingCoverage(ctx context.Context, gate *BillingCoverageGate, requestID, tenantID string,
	gateRequired bool, components []pricing.ComponentRequest, policy BillingOutagePolicy) ([32]byte, bool, error) {
	fingerprint := billingCoverageInputFingerprint(tenantID, gateRequired, components)
	checked := billingCoverageCheckRequired(gate, tenantID, gateRequired, components)
	if !checked {
		return fingerprint, false, nil
	}
	return fingerprint, true, gate.Check(ctx, requestID, tenantID, components, policy)
}

func verifyBillingCoverage(gate *BillingCoverageGate, checkedFingerprint [32]byte, checked bool, tenantID string,
	gateRequired bool, components []pricing.ComponentRequest) error {
	if !checked && !billingCoverageCheckRequired(gate, tenantID, gateRequired, components) {
		return nil
	}
	if checkedFingerprint != billingCoverageInputFingerprint(tenantID, gateRequired, components) {
		return billingCoverageInputsChangedError()
	}
	return nil
}

func billingCoverageInputsChangedError() error {
	return status.Error(codes.Aborted, "billing coverage inputs changed; retry")
}

func mergeBillingGateUpdateCandidate[O dao.Object](ctx context.Context, generic *GenericServer[O],
	requestObject O, updateMask *fieldmaskpb.FieldMask) (O, O, error) {
	var zero O
	if generic.isNil(requestObject) {
		return zero, zero, status.Error(codes.InvalidArgument, "object is mandatory")
	}
	requestID := requestObject.GetId()
	if requestID == "" {
		return zero, zero, status.Error(codes.Internal, "object identifier is mandatory")
	}
	response, err := generic.dao.Get().SetId(requestID).Do(auth.ContextForMutationTarget(ctx))
	if err != nil {
		return zero, zero, ConvertDAOErrorToGRPC(err, "get", requestID)
	}
	current := response.GetObject()
	if generic.isNil(current) {
		return zero, zero, status.Errorf(codes.InvalidArgument, "object with identifier '%s' doesn't exist", requestID)
	}
	candidate, err := generic.applyMaskAndRestoreProtectedFields(ctx, requestObject, current, updateMask)
	if err != nil {
		return zero, zero, err
	}
	assignedTenant, err := generic.determineAssignedTenant(ctx, candidate, current)
	if err != nil {
		return zero, zero, err
	}
	if err := generic.setTenant(ctx, candidate, assignedTenant); err != nil {
		return zero, zero, err
	}
	if assignedTenant != generic.getMetadata(current).GetTenant() {
		if err := generic.checkAllowedTenant(assignedTenant); err != nil {
			return zero, zero, err
		}
	}
	return current, candidate, nil
}

// isReservedBillingTenant reports whether tenantID is the shared or system tenant. Those tenants hold platform catalog
// items and are not billing accounts, so they have no coverage to check.
func isReservedBillingTenant(tenantID string) bool {
	return tenantID == auth.SharedTenant || tenantID == auth.SystemTenant
}

// computeInstanceGateComponents returns the metered components of a compute instance catalog item's default
// configuration. An editable value without a default is not a component, so it is not checked here.
func computeInstanceGateComponents(item *privatev1.ComputeInstanceCatalogItem) []pricing.ComponentRequest {
	return gateComponents(catalogPricingInputFromInventory(
		aggregateCatalogPricingInventory([]*privatev1.ComputeInstanceCatalogItem{item}, nil),
		serviceComputeInstance, item.GetId()))
}

// clusterGateComponents returns the metered components of a cluster catalog item's default configuration.
func clusterGateComponents(item *privatev1.ClusterCatalogItem) []pricing.ComponentRequest {
	return gateComponents(catalogPricingInputFromInventory(
		aggregateCatalogPricingInventory(nil, []*privatev1.ClusterCatalogItem{item}),
		serviceCluster, item.GetId()))
}

func gateComponents(input catalogPricingInput) []pricing.ComponentRequest {
	components := make([]pricing.ComponentRequest, 0, len(input.components))
	for _, component := range input.components {
		components = append(components, component.request)
	}
	return components
}
