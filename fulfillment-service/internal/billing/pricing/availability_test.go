/*
Copyright (c) 2026 Red Hat Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the
License. You may obtain a copy of the License at:

  http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific
language governing permissions and limitations under the License.
*/

package pricing_test

import (
	"context"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/ginkgo/v2/dsl/table"
	. "github.com/onsi/gomega"

	"github.com/osac-project/osac/fulfillment-service/internal/billing"
	"github.com/osac-project/osac/fulfillment-service/internal/billing/pricing"
	"github.com/osac-project/osac/fulfillment-service/internal/testing/billingfake"
)

type outageForServiceAdapter struct {
	billing.Adapter
}

func (a outageForServiceAdapter) FindServiceByName(ctx context.Context, name string) (billing.ServiceRef, error) {
	if name == "temporary_outage" {
		return billing.ServiceRef{}, billing.NewError(billing.ReasonTimeout, "FindServiceByName", true, 0)
	}
	return a.Adapter.FindServiceByName(ctx, name)
}

var _ = Describe("Availability classification", func() {
	DescribeTable("classifies a fresh pricing result",
		func(result pricing.Result, want pricing.Availability) {
			Expect(pricing.ClassifyResult(result)).To(Equal(want))
		},
		Entry("current complete", pricing.Result{Components: []pricing.ComponentResult{{State: pricing.StateCovered}}},
			pricing.Availability{Outcome: pricing.OutcomeCurrentComplete}),
		Entry("coverage gap", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateGap, Reason: pricing.ReasonCoverageGap,
		}}}, pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCoverageGap}),
		Entry("unsupported shape remains a coverage gap", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateGap, Reason: pricing.ReasonRateShapeUnsupported,
		}}}, pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonRateShapeUnsupported}),
		Entry("currency mismatch remains a coverage gap", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateGap, Reason: pricing.ReasonCurrencyMismatch,
		}}}, pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCurrencyMismatch}),
		Entry("unresolved currency remains a coverage gap", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateGap, Reason: pricing.ReasonCurrencyUnresolved,
		}}}, pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCurrencyUnresolved}),
		Entry("ambiguous provider result", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateAmbiguous, Reason: pricing.ReasonRateAmbiguous,
		}}}, pricing.Availability{Outcome: pricing.OutcomeAmbiguous, Reason: pricing.ReasonRateAmbiguous}),
		Entry("timeout outage", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateUnavailable, Reason: string(billing.ReasonTimeout),
		}}}, pricing.Availability{Outcome: pricing.OutcomeOutage, Reason: pricing.ReasonCoverageUnavailable}),
		Entry("5xx and open-circuit outage", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateUnavailable, Reason: string(billing.ReasonUnavailable),
		}}}, pricing.Availability{Outcome: pricing.OutcomeOutage, Reason: pricing.ReasonCoverageUnavailable}),
		Entry("unauthorized outage retains its reason", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateUnavailable, Reason: string(billing.ReasonUnauthorized),
		}}}, pricing.Availability{Outcome: pricing.OutcomeOutage, Reason: string(billing.ReasonUnauthorized)}),
		Entry("malformed provider result retains its reason", pricing.Result{Components: []pricing.ComponentResult{{
			State: pricing.StateUnavailable, Reason: string(billing.ReasonMalformed),
		}}}, pricing.Availability{Outcome: pricing.OutcomeOutage, Reason: string(billing.ReasonMalformed)}),
		Entry("empty result is not current", pricing.Result{},
			pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCoverageGap}),
	)

	It("classifies a configured provider adapter construction failure as a distinct outage", func() {
		Expect(pricing.ClassifyAdapterUnavailable()).To(Equal(pricing.Availability{
			Outcome: pricing.OutcomeOutage, Reason: pricing.ReasonProviderUnavailable,
		}))
	})

	DescribeTable("classifies exact-name provider mismatches and ambiguity",
		func(scenario billingfake.Scenario, component pricing.ComponentRequest, want pricing.Availability) {
			result, err := pricing.NewResolver(billingfake.New(scenario)).Resolve(context.Background(), pricing.Request{
				Currency: "USD", Components: []pricing.ComponentRequest{component},
			})
			Expect(err).ToNot(HaveOccurred())
			Expect(pricing.ClassifyResult(result)).To(Equal(want))
		},
		Entry("unknown service name is a gap", billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "service-1", Name: "compute_instance",
		}}}, pricing.ComponentRequest{
			Service: "unknown_service", Dimension: "instance_type", Values: map[string]string{"instance_type": "small"},
		}, pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCoverageGap}),
		Entry("unknown dimension name is a gap", billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "service-1", Name: "compute_instance",
		}}}, pricing.ComponentRequest{
			Service: "compute_instance", Dimension: "unknown_dimension",
			Values: map[string]string{"unknown_dimension": "small"},
		}, pricing.Availability{Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCoverageGap}),
		Entry("duplicate service names are ambiguous", billingfake.Scenario{Services: []billingfake.ServiceSpec{
			{ID: "service-1", Name: "compute_instance"}, {ID: "service-2", Name: "compute_instance"},
		}}, pricing.ComponentRequest{
			Service: "compute_instance", Dimension: "instance_type", Values: map[string]string{"instance_type": "small"},
		}, pricing.Availability{Outcome: pricing.OutcomeAmbiguous, Reason: pricing.ReasonRateAmbiguous}),
	)

	DescribeTable("classifies gate status before provider pricing",
		func(status pricing.GateStatus, want pricing.Availability) {
			resolver := pricing.NewResolver(nil)
			got, err := resolver.ResolveAvailability(context.Background(), status, pricing.Request{})
			Expect(err).ToNot(HaveOccurred())
			Expect(got).To(Equal(want))
		},
		Entry("unconfigured", pricing.GateStatus{},
			pricing.Availability{Outcome: pricing.OutcomeUnconfigured, Reason: pricing.ReasonBillingNotConfigured}),
		Entry("no connected assignment", pricing.GateStatus{Configured: true},
			pricing.Availability{Outcome: pricing.OutcomeNoAssignment, Reason: pricing.ReasonNoAssignment}),
		Entry("inactive account", pricing.GateStatus{Configured: true, AssignmentConnected: true, AccountState: billing.AccountInactive},
			pricing.Availability{Outcome: pricing.OutcomeAccountInactive, Reason: pricing.ReasonAccountInactive}),
		Entry("unknown account", pricing.GateStatus{Configured: true, AssignmentConnected: true, AccountState: billing.AccountUnknown},
			pricing.Availability{Outcome: pricing.OutcomeAccountUnknown, Reason: pricing.ReasonAccountUnknown}),
		Entry("unrecognized account state is unknown", pricing.GateStatus{Configured: true, AssignmentConnected: true, AccountState: billing.AccountState("FUTURE")},
			pricing.Availability{Outcome: pricing.OutcomeAccountUnknown, Reason: pricing.ReasonAccountUnknown}),
	)

	It("reports an outage, not a malformed request, when an eligible account has no provider adapter", func() {
		resolver := pricing.NewResolver(nil)
		got, err := resolver.ResolveAvailability(context.Background(),
			pricing.GateStatus{Configured: true, AssignmentConnected: true, AccountState: billing.AccountActive},
			pricing.Request{Components: []pricing.ComponentRequest{{Service: "compute_instance", Dimension: "instance_type",
				Values: map[string]string{"instance_type": "small"}}}})
		Expect(err).ToNot(HaveOccurred())
		Expect(got).To(Equal(pricing.Availability{Outcome: pricing.OutcomeOutage, Reason: pricing.ReasonProviderUnavailable}))
	})

	It("resolves fresh pricing for an active connected account", func() {
		adapter := billingfake.New(billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "service-1", Name: "compute_instance",
			Attributes: []billing.PriceableAttribute{{ID: "dimension-1", Name: "instance_type"}},
			Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{{
				DimensionID: "dimension-1", PriceMethod: "QUANTITY", UnitRate: "0.25",
			}}}},
		}}})
		resolver := pricing.NewResolver(adapter)
		availability, err := resolver.ResolveAvailability(context.Background(), pricing.GateStatus{
			Configured: true, AssignmentConnected: true, AccountState: billing.AccountActive,
		}, pricing.Request{Currency: "USD", Components: []pricing.ComponentRequest{{
			Service: "compute_instance", Dimension: "instance_type", Values: map[string]string{"instance_type": "small"},
		}}})
		Expect(err).ToNot(HaveOccurred())
		Expect(availability).To(Equal(pricing.Availability{Outcome: pricing.OutcomeCurrentComplete}))
		Expect(adapter.Count("FindServiceByName")).To(Equal(1))
	})

	It("prioritizes confirmed ambiguity over an outage and a gap", func() {
		result := pricing.Result{Components: []pricing.ComponentResult{
			{State: pricing.StateGap, Reason: pricing.ReasonCoverageGap},
			{State: pricing.StateAmbiguous, Reason: pricing.ReasonRateAmbiguous},
			{State: pricing.StateUnavailable, Reason: string(billing.ReasonTimeout)},
		}}
		Expect(pricing.ClassifyResult(result)).To(Equal(pricing.Availability{
			Outcome: pricing.OutcomeAmbiguous, Reason: pricing.ReasonRateAmbiguous,
		}))
	})

	It("keeps a confirmed coverage gap ahead of a separate provider outage", func() {
		adapter := outageForServiceAdapter{Adapter: billingfake.New(billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "service-1", Name: "compute_instance",
			Attributes: []billing.PriceableAttribute{{ID: "dimension-1", Name: "instance_type"}},
			Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{{
				DimensionID: "dimension-1", PriceMethod: "QUANTITY", UnitRate: "0.25",
			}}}},
		}}})}
		result, err := pricing.NewResolver(adapter).Resolve(context.Background(), pricing.Request{
			Currency: "USD",
			Components: []pricing.ComponentRequest{
				{Service: "temporary_outage", Dimension: "instance_type", Values: map[string]string{"instance_type": "small"}},
				{Service: "unknown_service", Dimension: "instance_type", Values: map[string]string{"instance_type": "small"}},
			},
		})
		Expect(err).ToNot(HaveOccurred())
		Expect(result.Aggregate).To(Equal(pricing.AggregateGapped))
		Expect(pricing.ClassifyResult(result)).To(Equal(pricing.Availability{
			Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCoverageGap,
		}))
	})

	It("keeps a precise gap reason when another component has only a generic gap", func() {
		result := pricing.Result{Components: []pricing.ComponentResult{
			{State: pricing.StateGap, Reason: pricing.ReasonCoverageGap},
			{State: pricing.StateGap, Reason: pricing.ReasonCurrencyUnresolved},
		}}
		Expect(pricing.ClassifyResult(result)).To(Equal(pricing.Availability{
			Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCurrencyUnresolved,
		}))
	})

	It("keeps a credentials reason when another component has a transient outage", func() {
		result := pricing.Result{Components: []pricing.ComponentResult{
			{State: pricing.StateUnavailable, Reason: string(billing.ReasonTimeout)},
			{State: pricing.StateUnavailable, Reason: string(billing.ReasonUnauthorized)},
		}}
		Expect(pricing.ClassifyResult(result)).To(Equal(pricing.Availability{
			Outcome: pricing.OutcomeOutage, Reason: string(billing.ReasonUnauthorized),
		}))
	})
})
