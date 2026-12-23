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
	"bytes"
	"context"
	"encoding/json"
	"log/slog"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/gomega"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/osac-project/osac/fulfillment-service/internal/billing/pricing"
)

var _ = Describe("Pricing availability observability", func() {
	It("counts outcomes with only provider and outcome labels", func() {
		const provider = "pricing-availability-test"
		for _, availability := range []pricing.Availability{
			{Outcome: pricing.OutcomeCurrentComplete},
			{Outcome: pricing.OutcomeCoverageGap},
			{Outcome: pricing.OutcomeAmbiguous},
			{Outcome: pricing.OutcomeOutage},
			{Outcome: pricing.OutcomeUnconfigured},
			{Outcome: pricing.OutcomeNoAssignment},
			{Outcome: pricing.OutcomeAccountInactive},
			{Outcome: pricing.OutcomeAccountUnknown},
			{Outcome: pricing.OutcomeOutage, Reason: "UNAUTHORIZED"},
			{Outcome: pricing.OutcomeOutage, Reason: "MALFORMED"},
			pricing.ClassifyAdapterUnavailable(),
		} {
			pricing.RecordAvailability(provider, availability)
		}

		families, err := prometheus.DefaultGatherer.Gather()
		Expect(err).ToNot(HaveOccurred())
		var outcomes map[string]float64
		for _, family := range families {
			if family.GetName() != "osac_billing_pricing_outcomes_total" {
				continue
			}
			outcomes = make(map[string]float64)
			for _, metric := range family.GetMetric() {
				labels := make(map[string]string, len(metric.GetLabel()))
				for _, label := range metric.GetLabel() {
					labels[label.GetName()] = label.GetValue()
				}
				if labels["provider"] != provider {
					continue
				}
				Expect(labels).To(HaveLen(2))
				Expect(labels).To(HaveKey("provider"))
				Expect(labels).To(HaveKey("outcome"))
				outcomes[labels["outcome"]] = metric.GetCounter().GetValue()
			}
		}
		Expect(outcomes).To(HaveKey("OUTAGE_UNAUTHORIZED"))
		Expect(outcomes).To(HaveKey("OUTAGE_MALFORMED"))
		Expect(outcomes).To(HaveKey("OUTAGE_PROVIDER_UNAVAILABLE"))
		for _, outcome := range []string{
			string(pricing.OutcomeCurrentComplete), string(pricing.OutcomeCoverageGap),
			string(pricing.OutcomeAmbiguous), string(pricing.OutcomeOutage),
			string(pricing.OutcomeUnconfigured), string(pricing.OutcomeNoAssignment),
			string(pricing.OutcomeAccountInactive), string(pricing.OutcomeAccountUnknown),
			"OUTAGE_UNAUTHORIZED", "OUTAGE_MALFORMED", "OUTAGE_PROVIDER_UNAVAILABLE",
		} {
			Expect(outcomes[outcome]).To(BeNumerically(">=", 1), outcome)
		}
	})

	It("logs an outage warning with only its stable reason and request id", func() {
		var output bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&output, nil))
		pricing.WarnOutage(context.Background(), logger, "request-123", pricing.Availability{
			Outcome: pricing.OutcomeOutage, Reason: "MALFORMED",
		})

		var record map[string]any
		Expect(json.Unmarshal(output.Bytes(), &record)).To(Succeed())
		Expect(record).To(HaveLen(5))
		Expect(record).To(HaveKeyWithValue("level", "WARN"))
		Expect(record).To(HaveKeyWithValue("msg", "billing pricing outage allowed by gate"))
		Expect(record).To(HaveKeyWithValue("reason", "MALFORMED"))
		Expect(record).To(HaveKeyWithValue("request_id", "request-123"))
		for _, sensitive := range []string{"provider-body", "account-id", "tenant-id", "external_billing_account_id"} {
			Expect(output.String()).ToNot(ContainSubstring(sensitive))
			Expect(record).ToNot(HaveKey(sensitive))
		}
	})

	It("preserves the adapter construction reason in an outage warning", func() {
		var output bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&output, nil))
		pricing.WarnOutage(context.Background(), logger, "request-456", pricing.ClassifyAdapterUnavailable())

		var record map[string]any
		Expect(json.Unmarshal(output.Bytes(), &record)).To(Succeed())
		Expect(record).To(HaveKeyWithValue("reason", "BILLING_PROVIDER_UNAVAILABLE"))
		Expect(record).To(HaveKeyWithValue("request_id", "request-456"))
	})

	It("does not emit an outage warning for a non-outage result", func() {
		var output bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&output, nil))
		pricing.WarnOutage(context.Background(), logger, "request-123", pricing.Availability{
			Outcome: pricing.OutcomeCoverageGap, Reason: pricing.ReasonCoverageGap,
		})
		Expect(output.String()).To(BeEmpty())
	})

	It("replaces a non-stable outage reason instead of logging provider detail", func() {
		var output bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&output, nil))
		pricing.WarnOutage(context.Background(), logger, "request-123", pricing.Availability{
			Outcome: pricing.OutcomeOutage,
			Reason:  "provider-body-secret account-id tenant-id external_billing_account_id",
		})

		var record map[string]any
		Expect(json.Unmarshal(output.Bytes(), &record)).To(Succeed())
		Expect(record).To(HaveKeyWithValue("reason", pricing.ReasonCoverageUnavailable))
		for _, sensitive := range []string{"provider-body-secret", "account-id", "tenant-id", "external_billing_account_id"} {
			Expect(output.String()).ToNot(ContainSubstring(sensitive))
		}
	})
})
