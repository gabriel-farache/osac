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
	"bytes"
	"context"
	"errors"
	"log/slog"
	"time"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/ginkgo/v2/dsl/table"
	. "github.com/onsi/gomega"
	"google.golang.org/grpc/codes"
	grpcstatus "google.golang.org/grpc/status"

	"github.com/osac-project/osac/fulfillment-service/internal/billing"
	"github.com/osac-project/osac/fulfillment-service/internal/billing/pricing"
	"github.com/osac-project/osac/fulfillment-service/internal/database"
	"github.com/osac-project/osac/fulfillment-service/internal/testing/billingfake"
	"github.com/osac-project/osac/fulfillment-service/internal/uuid"
	privatev1 "github.com/osac-project/osac/proto/gen/osac/private/v1"
)

// seedInTransaction runs fixture writes in one committed transaction, as the DAO writes require.
func seedInTransaction(seed func(context.Context)) {
	GinkgoHelper()
	Expect(tm.Run(context.Background(), func(tx database.Tx) error {
		seed(database.TxIntoContext(context.Background(), tx))
		return nil
	})).To(Succeed())
}

// gateCheck runs the gate inside the ordinary unary transaction boundary, as a handler does.
func gateCheck(ctx context.Context, gate *BillingCoverageGate, tenant, requestID string,
	components []pricing.ComponentRequest, policy BillingOutagePolicy) error {
	_, err := billingRPC(ctx, func(c context.Context, _ struct{}) (struct{}, error) {
		return struct{}{}, gate.Check(c, requestID, tenant, components, policy)
	}, struct{}{})
	return err
}

func gateInstanceTypeComponents() []pricing.ComponentRequest {
	return []pricing.ComponentRequest{{
		Service: serviceComputeInstance, Dimension: dimensionInstanceType,
		Values: map[string]string{dimensionInstanceType: "small"},
	}}
}

func gateCoveredScenario() billingfake.Scenario {
	return estimateComputeProvider([]billing.RateRow{{DimensionID: "dim-1", PriceMethod: "QUANTITY", UnitRate: "0.000123"}},
		[]billing.PriceableAttribute{{ID: "dim-1", Name: dimensionInstanceType}})
}

func testBillingGate(provider *billing.Provider, output *bytes.Buffer) *BillingCoverageGate {
	gateLogger := logger
	if output != nil {
		gateLogger = slog.New(slog.NewJSONHandler(output, nil))
	}
	gate, err := NewBillingCoverageGate().SetLogger(gateLogger).SetProvider(provider).Build()
	ExpectWithOffset(1, err).NotTo(HaveOccurred())
	return gate
}

var _ = Describe("Billing coverage gate", func() {
	var tenant string

	connected := privatev1.TenantBillingAssignmentConnectionState_TENANT_BILLING_ASSIGNMENT_CONNECTION_STATE_CONNECTED
	active := privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_ACTIVE

	seedAssignment := func(connection privatev1.TenantBillingAssignmentConnectionState,
		state privatev1.BillingAccountState, currency string) {
		seedInTransaction(func(seedCtx context.Context) {
			accountID := seedCatalogPricingAccount(seedCtx, uuid.New(), currency, state)
			seedCatalogPricingAssignmentWithState(seedCtx, tenant, accountID, connection)
		})
	}

	BeforeEach(func() {
		tenant = "gate-tenant-" + uuid.New()
		seedInTransaction(func(seedCtx context.Context) { seedCatalogPricingTenant(seedCtx, tenant) })
	})

	DescribeTable("refuses a configuration the tenant's billing cannot cover",
		func(setup func(), scenario billingfake.Scenario, policy BillingOutagePolicy, wantReason string) {
			ctx := priceEstimateRequestContext(tenant)
			setup()
			fake := billingfake.New(scenario)
			gate := testBillingGate(fake.Provider(), nil)
			err := gateCheck(ctx, gate, tenant, "req-1", gateInstanceTypeComponents(), policy)
			if wantReason == "" {
				Expect(err).NotTo(HaveOccurred())
				return
			}
			Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
			Expect(priceEstimateReason(err)).To(Equal(wantReason))
			Expect(grpcstatus.Convert(err).Message()).To(Equal(wantReason))
		},
		Entry("no assignment", func() {}, gateCoveredScenario(), FailClosedOnOutage,
			"BILLING_ACCOUNT_UNAVAILABLE"),
		Entry("pending assignment", func() {
			seedAssignment(privatev1.TenantBillingAssignmentConnectionState_TENANT_BILLING_ASSIGNMENT_CONNECTION_STATE_PENDING, active, "USD")
		}, gateCoveredScenario(), FailClosedOnOutage, "BILLING_ACCOUNT_UNAVAILABLE"),
		Entry("inactive account", func() {
			seedAssignment(connected, privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_INACTIVE, "USD")
		}, gateCoveredScenario(), FailClosedOnOutage, "ACCOUNT_INACTIVE"),
		Entry("unknown account", func() {
			seedAssignment(connected, privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_UNKNOWN, "USD")
		}, gateCoveredScenario(), FailClosedOnOutage, "ACCOUNT_STATE_UNKNOWN"),
		Entry("service the provider does not carry", func() {
			seedAssignment(connected, active, "USD")
		}, billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "svc-1", Name: "other_service",
			Attributes: []billing.PriceableAttribute{{ID: "dim-1", Name: dimensionInstanceType}},
			Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{
				{DimensionID: "dim-1", PriceMethod: "QUANTITY", UnitRate: "0.000123"}}}},
		}}}, FailClosedOnOutage, "BILLING_COVERAGE_GAP"),
		Entry("dimension the provider does not carry", func() {
			seedAssignment(connected, active, "USD")
		}, estimateComputeProvider(nil, nil), FailClosedOnOutage, "BILLING_COVERAGE_GAP"),
		Entry("unsupported rate shape", func() {
			seedAssignment(connected, active, "USD")
		}, estimateComputeProvider([]billing.RateRow{{DimensionID: "dim-1", PriceMethod: "TIERED", UnitRate: "0.000123"}},
			[]billing.PriceableAttribute{{ID: "dim-1", Name: dimensionInstanceType}}), FailClosedOnOutage,
			"BILLING_RATE_SHAPE_UNSUPPORTED"),
		Entry("unresolved currency", func() {
			seedAssignment(connected, active, "")
		}, billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "svc-1", Name: serviceComputeInstance,
			Attributes: []billing.PriceableAttribute{{ID: "dim-1", Name: dimensionInstanceType}},
			Rates: map[string]billingfake.RateCardSpec{
				"USD": {Rows: []billing.RateRow{{DimensionID: "dim-1", PriceMethod: "QUANTITY", UnitRate: "0.000123"}}},
				"EUR": {Rows: []billing.RateRow{{DimensionID: "dim-1", PriceMethod: "QUANTITY", UnitRate: "0.000456"}}},
			},
		}}}, FailClosedOnOutage, "BILLING_CURRENCY_UNRESOLVED"),
		Entry("ambiguous rate", func() {
			seedAssignment(connected, active, "USD")
		}, billingfake.Scenario{Services: []billingfake.ServiceSpec{
			{ID: "svc-1", Name: serviceComputeInstance, Attributes: []billing.PriceableAttribute{{ID: "dim-1", Name: dimensionInstanceType}},
				Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{{DimensionID: "dim-1", PriceMethod: "QUANTITY", UnitRate: "0.000123"}}}}},
			{ID: "svc-2", Name: serviceComputeInstance, Attributes: []billing.PriceableAttribute{{ID: "dim-1", Name: dimensionInstanceType}},
				Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{{DimensionID: "dim-1", PriceMethod: "QUANTITY", UnitRate: "0.000123"}}}}},
		}}, FailClosedOnOutage, "BILLING_RATE_AMBIGUOUS"),
		Entry("current and complete rates are allowed", func() {
			seedAssignment(connected, active, "USD")
		}, gateCoveredScenario(), FailClosedOnOutage, ""),
	)

	It("fails closed on a provider outage when publishing", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		fake := billingfake.New(gateCoveredScenario())
		fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: billing.ReasonTimeout})
		err := gateCheck(ctx, testBillingGate(fake.Provider(), nil), tenant, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_UNAVAILABLE"))
	})

	It("maps every provider outage class to the stable tenant-facing reason", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		fake := billingfake.New(gateCoveredScenario())
		gate := testBillingGate(fake.Provider(), nil)

		for _, reason := range []billing.Reason{billing.ReasonTimeout, billing.ReasonUnauthorized, billing.ReasonMalformed} {
			fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: reason})
			err := gateCheck(ctx, gate, tenant, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)
			Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
			Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_UNAVAILABLE"))
		}
	})

	It("fails closed when the provider adapter cannot be built", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		provider := billing.NewProvider(billingfake.Key, nil, errors.New("credential Secret is unreadable"))
		err := gateCheck(ctx, testBillingGate(provider, nil), tenant, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_UNAVAILABLE"))
	})

	It("allows a provider outage with a warning that carries only the stable reason and request id", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		fake := billingfake.New(gateCoveredScenario())
		fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: billing.ReasonTimeout})
		var output bytes.Buffer
		err := gateCheck(ctx, testBillingGate(fake.Provider(), &output), tenant, "req-launch-7", gateInstanceTypeComponents(),
			AllowOnOutage)
		Expect(err).NotTo(HaveOccurred())
		Expect(output.String()).To(ContainSubstring(`"reason":"BILLING_COVERAGE_UNAVAILABLE"`))
		Expect(output.String()).To(ContainSubstring(`"request_id":"req-launch-7"`))
		Expect(output.String()).NotTo(ContainSubstring(tenant))
	})

	It("still refuses a coverage gap when the policy allows an outage", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		fake := billingfake.New(estimateComputeProvider(nil, nil))
		err := gateCheck(ctx, testBillingGate(fake.Provider(), nil), tenant, "req-1", gateInstanceTypeComponents(), AllowOnOutage)
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_GAP"))
	})

	It("never calls the provider for the shared or system tenant, even without an assignment", func() {
		fake := billingfake.New(estimateComputeProvider(nil, nil))
		gate := testBillingGate(fake.Provider(), nil)
		ctx := priceEstimateRequestContext(tenant)
		for _, reserved := range []string{"shared", "system"} {
			Expect(gateCheck(ctx, gate, reserved, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)).To(Succeed())
		}
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("skips the check when billing is not configured", func() {
		fake := billingfake.New(estimateComputeProvider(nil, nil))
		ctx := priceEstimateRequestContext(tenant)
		gate := testBillingGate(billing.NewProvider("", nil, nil), nil)
		Expect(gateCheck(ctx, gate, tenant, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)).To(Succeed())
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("skips the check when the configuration has no metered components", func() {
		fake := billingfake.New(estimateComputeProvider(nil, nil))
		ctx := priceEstimateRequestContext(tenant)
		Expect(gateCheck(ctx, testBillingGate(fake.Provider(), nil), tenant, "req-1", nil, FailClosedOnOutage)).To(Succeed())
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("resolves fresh rates on every check instead of reusing an earlier answer", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		fake := billingfake.New(gateCoveredScenario())
		gate := testBillingGate(fake.Provider(), nil)
		Expect(gateCheck(ctx, gate, tenant, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)).To(Succeed())
		first := fake.Count("GetServiceRateCard")
		Expect(gateCheck(ctx, gate, tenant, "req-2", gateInstanceTypeComponents(), FailClosedOnOutage)).To(Succeed())
		Expect(fake.Count("GetServiceRateCard")).To(BeNumerically(">", first))
	})

	It("bounds concurrent provider checks and refuses excess work with a stable reason", func() {
		ctx := priceEstimateRequestContext(tenant)
		seedAssignment(connected, active, "USD")
		fake := billingfake.New(gateCoveredScenario())
		fake.SetDelay("FindServiceByName", 2*time.Second)
		gate := testBillingGate(fake.Provider(), nil)
		results := make(chan error, 2)
		for i := 0; i < 2; i++ {
			go func() {
				results <- gateCheck(ctx, gate, tenant, "req-concurrent", gateInstanceTypeComponents(), FailClosedOnOutage)
			}()
		}
		Eventually(func() int { return fake.Count("FindServiceByName") }, 5*time.Second).Should(Equal(2))

		err := gateCheck(ctx, gate, tenant, "req-over-limit", gateInstanceTypeComponents(), FailClosedOnOutage)
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_UNAVAILABLE"))
		Expect(<-results).To(Succeed())
		Expect(<-results).To(Succeed())
	})

	It("keeps the account and assignment identifiers out of the refusal", func() {
		ctx := priceEstimateRequestContext(tenant)
		providerReference := "provider-native-" + uuid.New()
		var accountID string
		seedInTransaction(func(seedCtx context.Context) {
			accountID = seedCatalogPricingAccount(seedCtx, providerReference, "USD", active)
			seedCatalogPricingAssignmentWithState(seedCtx, tenant, accountID, connected)
		})
		fake := billingfake.New(estimateComputeProvider(nil, nil))
		err := gateCheck(ctx, testBillingGate(fake.Provider(), nil), tenant, "req-1", gateInstanceTypeComponents(), FailClosedOnOutage)
		Expect(err).To(HaveOccurred())
		Expect(err.Error()).NotTo(ContainSubstring(tenant))
		Expect(err.Error()).NotTo(ContainSubstring(accountID))
		Expect(err.Error()).NotTo(ContainSubstring(providerReference))
	})

	It("reports a builder without a provider or logger as an error", func() {
		_, err := NewBillingCoverageGate().SetLogger(logger).Build()
		Expect(err).To(MatchError(ContainSubstring("provider is mandatory")))
		_, err = NewBillingCoverageGate().SetProvider(billing.NewProvider("", nil, nil)).Build()
		Expect(err).To(MatchError(ContainSubstring("logger is mandatory")))
	})
})

// disabledBillingCoverageGate returns the gate of a deployment without billing, which checks nothing.
func disabledBillingCoverageGate() *BillingCoverageGate {
	return testBillingGate(billing.NewProvider("", nil, nil), nil)
}
