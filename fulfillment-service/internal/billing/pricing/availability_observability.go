/*
Copyright (c) 2026 Red Hat Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the
License. You may obtain a copy of the License at:

  http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific
language governing permissions and limitations under the License.
*/

package pricing

import (
	"context"
	"log/slog"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/osac-project/osac/fulfillment-service/internal/billing"
)

const availabilityOutcomesMetricName = "osac_billing_pricing_outcomes_total"

var availabilityOutcomes = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name: availabilityOutcomesMetricName,
	Help: "Pricing availability classifications by provider and outcome.",
}, []string{"provider", "outcome"})

func init() {
	prometheus.MustRegister(availabilityOutcomes)
}

// RecordAvailability counts one classification for a stable provider key. The metric has no tenant, account, or
// resource labels.
func RecordAvailability(provider string, availability Availability) {
	availabilityOutcomes.WithLabelValues(provider, availabilityMetricOutcome(availability)).Inc()
}

// WarnOutage emits the gate warning with only the stable reason and request id. Call it only when the write policy
// allows progress despite the provider outage.
func WarnOutage(ctx context.Context, logger *slog.Logger, requestID string, availability Availability) {
	if logger == nil || availability.Outcome != OutcomeOutage {
		return
	}
	reason := ReasonCoverageUnavailable
	switch availability.Reason {
	case ReasonCoverageUnavailable, ReasonProviderUnavailable,
		string(billing.ReasonUnauthorized), string(billing.ReasonMalformed):
		reason = availability.Reason
	}
	logger.WarnContext(ctx, "billing pricing outage allowed by gate",
		slog.String("reason", reason),
		slog.String("request_id", requestID),
	)
}

func availabilityMetricOutcome(availability Availability) string {
	if availability.Outcome != OutcomeOutage {
		return string(availability.Outcome)
	}
	switch availability.Reason {
	case string(billing.ReasonUnauthorized):
		return "OUTAGE_UNAUTHORIZED"
	case string(billing.ReasonMalformed):
		return "OUTAGE_MALFORMED"
	case ReasonProviderUnavailable:
		return "OUTAGE_PROVIDER_UNAVAILABLE"
	default:
		return string(OutcomeOutage)
	}
}
