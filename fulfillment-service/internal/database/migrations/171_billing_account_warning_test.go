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
	"strings"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/ginkgo/v2/dsl/table"
	. "github.com/onsi/gomega"
)

// insertBillingAccountStatusField inserts a valid account whose status carries one extra field as a JSON value.
const insertBillingAccountStatusField = `insert into billing_accounts (id, name, tenant, creator, data)
	values ($1, $2, 'system', 'system', jsonb_set($3::jsonb, array['status', $4::text], $5::jsonb))`

var _ = DescribeMigration("Add billing account warnings", func() {
	It("stores a field warning on insert and update, and clears it", func(ctx context.Context) {
		Expect(tool.Migrate(ctx, 171)).To(Succeed())
		_, err := conn.Exec(ctx, `insert into billing_accounts (id, name, tenant, creator, data)
			values ('warned', $1, 'system', 'system', jsonb_set(jsonb_set($2::jsonb,
			'{status,warning_code}', '"PROVIDER_MISSING_REGION"'), '{status,warning_message}', '"Region missing."'))`,
			billingAccountName("warned"), billingAccountData("warned", nil))
		Expect(err).ToNot(HaveOccurred())

		_, err = conn.Exec(ctx, `update billing_accounts set data = jsonb_set(jsonb_set(data,
			'{status,warning_code}', '"PROVIDER_NEW_CODE"'), '{status,warning_message}', '"Region restored."')
			where id = 'warned'`)
		Expect(err).ToNot(HaveOccurred())
		var code, message string
		Expect(conn.QueryRow(ctx, `select data -> 'status' ->> 'warning_code', data -> 'status' ->> 'warning_message'
			from billing_accounts where id = 'warned'`).Scan(&code, &message)).To(Succeed())
		Expect(code).To(Equal("PROVIDER_NEW_CODE"))
		Expect(message).To(Equal("Region restored."))

		_, err = conn.Exec(ctx, `update billing_accounts set data = data #- '{status,warning_code}' #- '{status,warning_message}'
			where id = 'warned'`)
		Expect(err).ToNot(HaveOccurred())
	})

	It("accepts absent warnings", func(ctx context.Context) {
		Expect(tool.Migrate(ctx, 171)).To(Succeed())
		_, err := conn.Exec(ctx, insertBillingAccount, "absent", billingAccountName("absent"),
			billingAccountData("absent", nil))
		Expect(err).ToNot(HaveOccurred())
	})

	DescribeTable("accepts valid or empty warning fields", func(ctx context.Context, field, value string) {
		Expect(tool.Migrate(ctx, 171)).To(Succeed())
		_, err := conn.Exec(ctx, insertBillingAccountStatusField, "accepted", billingAccountName("accepted"),
			billingAccountData("accepted", nil), field, value)
		Expect(err).ToNot(HaveOccurred())
	},
		Entry("warning code at the 64 character limit", "warning_code", `"A`+strings.Repeat("A", 63)+`"`),
		Entry("warning code with digits and underscores", "warning_code", `"PROVIDER_1_NOTE"`),
		Entry("warning message at the 512 character limit", "warning_message", `"`+strings.Repeat("m", 512)+`"`),
		Entry("empty warning code", "warning_code", `""`),
		Entry("empty warning message", "warning_message", `""`),
	)

	DescribeTable("rejects malformed or unknown warning fields", func(ctx context.Context, field, value, message string) {
		Expect(tool.Migrate(ctx, 171)).To(Succeed())
		rejectTriggerStatement(ctx, "23514", message, insertBillingAccountStatusField, "malformed",
			billingAccountName("malformed"), billingAccountData("malformed", nil), field, value)
	},
		Entry("lowercase warning code", "warning_code", `"provider_missing_region"`,
			"invalid billing account warning"),
		Entry("warning code over 64 characters", "warning_code", `"`+strings.Repeat("A", 65)+`"`,
			"invalid billing account warning"),
		Entry("warning code with a space", "warning_code", `"BAD CODE"`, "invalid billing account warning"),
		Entry("warning code starting with a digit", "warning_code", `"1_CODE"`, "invalid billing account warning"),
		Entry("warning message over 512 characters", "warning_message", `"`+strings.Repeat("m", 513)+`"`,
			"invalid billing account warning"),
		Entry("non-string warning code", "warning_code", `7`, "invalid billing account field type"),
		Entry("null warning message", "warning_message", `null`, "invalid billing account field type"),
		Entry("unknown warning key", "warning_detail", `"x"`, "invalid billing account payload"),
	)
})
