/*
Copyright (c) 2026 Red Hat Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the
License. You may obtain a copy of the License at

  http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific
language governing permissions and limitations under the License.
*/

package migrations

import (
	"context"
	"encoding/json"
	"strings"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/gomega"
)

var _ = DescribeMigration("Billing account number", func() {
	It("admits a string account number of at most 256 characters and rejects other shapes", func(ctx context.Context) {
		payload := func(number any) string {
			data, err := json.Marshal(map[string]any{"spec": map[string]any{}, "status": map[string]any{
				"provider_key": "m360", "provider_account_reference": "native-number", "account_number": number,
				"state": "BILLING_ACCOUNT_STATE_ACTIVE", "state_observation_timestamp": "2026-03-01T01:02:03.000004Z",
			}})
			Expect(err).ToNot(HaveOccurred())
			return string(data)
		}
		rejectTriggerStatement(ctx, "23514", "invalid billing account payload", insertBillingAccount,
			"number-before", billingAccountName("number-before"), payload("ACC-0001"))

		Expect(tool.Migrate(ctx, 165)).To(Succeed())

		rejectTriggerStatement(ctx, "23514", "invalid billing account field type", insertBillingAccount,
			"number-wrong-type", billingAccountName("number-wrong-type"), payload(7))
		rejectTriggerStatement(ctx, "23514", "invalid billing account status", insertBillingAccount,
			"number-too-long", billingAccountName("number-too-long"), payload(strings.Repeat("9", 257)))

		_, err := conn.Exec(ctx, insertBillingAccount, "number-ok", billingAccountName("number-ok"),
			payload(strings.Repeat("é", 256)))
		Expect(err).ToNot(HaveOccurred(), "the limit counts characters, as the API field does")
		var number string
		Expect(conn.QueryRow(ctx, `select data->'status'->>'account_number' from billing_accounts where id = 'number-ok'`).
			Scan(&number)).To(Succeed())
		Expect(number).To(Equal(strings.Repeat("é", 256)))
	})
})
