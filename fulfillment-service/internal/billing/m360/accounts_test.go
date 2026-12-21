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
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/ginkgo/v2/dsl/table"
	. "github.com/onsi/gomega"

	"github.com/osac-project/osac/fulfillment-service/internal/billing"
)

var _ = Describe("M360 accounts", func() {
	var (
		fake    *fakeServer
		adapter billing.Adapter
		queries chan url.Values
	)

	build := func(h http.HandlerFunc) {
		queries = make(chan url.Values, 100)
		fake = newFakeServer(func(w http.ResponseWriter, r *http.Request) {
			queries <- r.URL.Query()
			h(w, r)
		})
		var err error
		adapter, err = New(billing.Config{BaseURL: fake.URL + "/api/v1/external", Credential: testToken, RetryCount: 3,
			BreakerThreshold: 5, BreakerWindow: 30 * time.Second, BreakerOpen: 30 * time.Second}).
			SetLogger(logger).Build()
		Expect(err).ToNot(HaveOccurred())
	}

	AfterEach(func() {
		fake.expectOnlyGET()
	})

	Describe("ListAccounts", func() {
		It("reads raw status names from the __r objects and returns the next page token", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, false, `[
					{"Id":"a1","Name":"Acme","ExternalId":"ext-1","Status":null,"Status__r":null,
					 "ApprovalStatus":"7d1b","ApprovalStatus__r":{"Name":"Approved"}},
					{"Id":"a2","Name":"Beta","Status":"3c9e","Status__r":{"Name":"Weird"},"ApprovalStatus":"7d1b",
					 "ApprovalStatus__r":{"Name":"Pending"}}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{Size: 5, Token: "3"})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Next).To(Equal("1"))
			Expect(page.Accounts).To(HaveLen(2))
			Expect(page.Accounts[0].ExternalID).To(Equal("ext-1"))
			Expect(page.Accounts[0].RawStatus).To(BeEmpty(), "a null Status has no readable value; the UUID is never exposed")
			Expect(page.Accounts[0].ApprovalStatus).To(Equal("Approved"))
			Expect(page.Accounts[0].Ref.ID()).To(Equal("a1"))
			Expect(page.Accounts[1].ExternalID).To(BeEmpty())
			Expect(page.Accounts[1].RawStatus).To(Equal("Weird"))
			Expect(page.Accounts[1].ApprovalStatus).To(Equal("Pending"))
			q := <-queries
			Expect(q.Get("size")).To(Equal("5"))
			Expect(q.Get("page")).To(Equal("3"))
			Expect(q.Has("pageSize")).To(BeFalse(), "M360 ignores pageSize")
		})

		DescribeTable("maps Status and ApprovalStatus to the normalized state",
			func(status, approval string, want billing.AccountState) {
				statusJSON := "null"
				if status != "" {
					statusJSON = `{"Name":"` + status + `"}`
				}
				approvalJSON := "null"
				if approval != "" {
					approvalJSON = `{"Name":"` + approval + `"}`
				}
				build(func(w http.ResponseWriter, _ *http.Request) {
					_, _ = w.Write([]byte(listBody(0, true,
						`[{"Id":"a1","Status__r":`+statusJSON+`,"ApprovalStatus__r":`+approvalJSON+`}]`)))
				})
				page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
				Expect(err).ToNot(HaveOccurred())
				Expect(page.Accounts[0].State).To(Equal(want))
			},
			Entry("complete and active", "Active", "Approved", billing.AccountActive),
			Entry("complete and inactive status", "Inactive", "Approved", billing.AccountInactive),
			Entry("complete and inactive approval", "Active", "Rejected", billing.AccountInactive),
			Entry("both inactive", "Inactive", "Rejected", billing.AccountInactive),
			Entry("missing approval is ambiguous, never ACTIVE", "Active", "", billing.AccountUnknown),
			Entry("missing status is ambiguous, never ACTIVE", "", "Approved", billing.AccountUnknown),
			Entry("missing both", "", "", billing.AccountUnknown),
			Entry("unmapped status value", "Weird", "Approved", billing.AccountUnknown),
			Entry("unmapped approval value", "Active", "Pending", billing.AccountUnknown),
		)

		It("never derives a base currency: M360 has no currency field", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Id":"a1","Status__r":{"Name":"Active"},
					"ApprovalStatus__r":{"Name":"Approved"}}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts[0].BaseCurrency).To(BeEmpty())
		})

		It("ends paging on the last page", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(1, true, `[{"Id":"a21"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{Token: "1"})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Next).To(BeEmpty())
		})

		DescribeTable("clamps the page size to the provider maximum of 20",
			func(requested int, sent int) {
				build(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(listBody(0, true, `[]`))) })
				_, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{Size: requested})
				Expect(err).ToNot(HaveOccurred())
				Expect((<-queries).Get("size")).To(Equal(strconv.Itoa(sent)))
			},
			Entry("zero means max", 0, 20),
			Entry("negative means max", -3, 20),
			Entry("over max", 500, 20),
			Entry("within bounds", 7, 7),
		)

		It("fails instead of buffering a native page larger than the size requested", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, false, `[{"Id":"a1"},{"Id":"a2"},{"Id":"a3"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{Size: 2})
			Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
			Expect(page.Accounts).To(BeNil())
			Expect((<-queries).Get("size")).To(Equal("2"))
		})

		It("rejects an oversized native page even when the exact-match filter would narrow it", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, false, `[
					{"Id":"a1","ExternalId":"ext-1","Name":"Acme"},
					{"Id":"a2","ExternalId":"ext-2","Name":"Acme"},
					{"Id":"a3","ExternalId":"ext-3","Name":"Acme"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(),
				billing.AccountFilter{ExternalID: "ext-1"}, billing.Page{Size: 2})
			Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
			Expect(page.Accounts).To(BeNil(), "the oversized page is rejected before the filter narrows it")
		})

		It("rejects a native page larger than the clamped maximum even when a larger size was requested", func() {
			items := make([]string, maxPageSize+1)
			for i := range items {
				items[i] = `{"Id":"a` + strconv.Itoa(i) + `"}`
			}
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[`+strings.Join(items, ",")+`]`)))
			})
			_, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{Size: 500})
			Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
			Expect((<-queries).Get("size")).To(Equal("20"), "the bound is the clamped size, not the raw request")
		})

		It("accepts a native page that holds exactly the size requested", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Id":"a1"},{"Id":"a2"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{Size: 2})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(2))
		})

		It("returns an empty page without error when the provider has no accounts", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(listBody(0, true, `[]`))) })
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(BeEmpty())
			Expect(page.Next).To(BeEmpty())
		})

		It("passes duplicate accounts through unchanged", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Id":"a1"},{"Id":"a1"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(2))
		})

		It("returns an account without an id annotated and preserves its external ID", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Name":"Acme","ExternalId":"ext-1"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Ref.ID()).To(BeEmpty())
			Expect(page.Accounts[0].ExternalID).To(Equal("ext-1"))
			Expect(page.Accounts[0].Problem).To(Equal(&billing.AccountProblem{
				Code: "MISSING_PROVIDER_ID", Message: "provider account Id is missing or unreadable",
			}))
		})

		DescribeTable("annotates unreadable known fields while retaining readable values",
			func(item, wantCode, wantMessage, wantName, wantExternalID, wantStatus, wantApproval string) {
				build(func(w http.ResponseWriter, _ *http.Request) {
					_, _ = w.Write([]byte(listBody(0, true, `[`+item+`]`)))
				})
				page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
				Expect(err).ToNot(HaveOccurred())
				Expect(page.Accounts).To(HaveLen(1))
				account := page.Accounts[0]
				Expect(account.Problem).ToNot(BeNil())
				Expect(account.Problem.Code).To(Equal(wantCode))
				Expect(account.Problem.Message).To(Equal(wantMessage))
				Expect(account.Name).To(Equal(wantName))
				Expect(account.ExternalID).To(Equal(wantExternalID))
				Expect(account.RawStatus).To(Equal(wantStatus))
				Expect(account.ApprovalStatus).To(Equal(wantApproval))
			},
			Entry("non-string Name", `{"Id":"a1","Name":7,"ExternalId":"ext-1","Status__r":{"Name":"Active"},"ApprovalStatus__r":{"Name":"Approved"}}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: Name", "", "ext-1", "Active", "Approved"),
			Entry("Name with U+0000", `{"Id":"a1","Name":"bad\u0000name","ExternalId":"ext-1"}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: Name", "", "ext-1", "", ""),
			Entry("non-string ExternalId", `{"Id":"a1","Name":"Acme","ExternalId":7}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: ExternalId", "Acme", "", "", ""),
			Entry("ExternalId with U+0000", `{"Id":"a1","Name":"Acme","ExternalId":"bad\u0000value"}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: ExternalId", "Acme", "", "", ""),
			Entry("non-object Status__r", `{"Id":"a1","ExternalId":"ext-1","Status__r":7}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: Status__r", "", "ext-1", "", ""),
			Entry("non-string Status__r Name", `{"Id":"a1","ExternalId":"ext-1","Status__r":{"Name":7}}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: Status__r", "", "ext-1", "", ""),
			Entry("non-object ApprovalStatus__r", `{"Id":"a1","ExternalId":"ext-1","ApprovalStatus__r":[]}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: ApprovalStatus__r", "", "ext-1", "", ""),
			Entry("non-string ApprovalStatus__r Name", `{"Id":"a1","ExternalId":"ext-1","ApprovalStatus__r":{"Name":null}}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: ApprovalStatus__r", "", "ext-1", "", ""),
			Entry("stable order for multiple fields", `{"Id":"a1","Name":7,"ExternalId":8,"ApprovalStatus__r":{},"Status__r":[]}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: Name, ExternalId, Status__r, ApprovalStatus__r", "", "", "", ""),
			Entry("missing identity and other fields", `{"Id":null,"Name":7,"ExternalId":"ext-1"}`,
				"MISSING_PROVIDER_ID", "provider account Id is missing or unreadable; provider fields could not be read: Name", "", "ext-1", "", ""),
			Entry("Id with U+0000", `{"Id":"bad\u0000id","ExternalId":"ext-1"}`,
				"MISSING_PROVIDER_ID", "provider account Id is missing or unreadable", "", "ext-1", "", ""),
			Entry("Status__r Name with U+0000", `{"Id":"a1","ExternalId":"ext-1","Status__r":{"Name":"bad\u0000status"}}`,
				"MALFORMED_PROVIDER_FIELD", "provider fields could not be read: Status__r", "", "ext-1", "", ""),
		)

		DescribeTable("treats a JSON null optional scalar as absent",
			func(item, wantName, wantExternalID string) {
				build(func(w http.ResponseWriter, _ *http.Request) {
					_, _ = w.Write([]byte(listBody(0, true, `[`+item+`]`)))
				})
				page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
				Expect(err).ToNot(HaveOccurred())
				Expect(page.Accounts).To(HaveLen(1))
				Expect(page.Accounts[0].Ref.ID()).To(Equal("a1"))
				Expect(page.Accounts[0].Name).To(Equal(wantName))
				Expect(page.Accounts[0].ExternalID).To(Equal(wantExternalID))
				Expect(page.Accounts[0].Problem).To(BeNil())
			},
			Entry("null Name", `{"Id":"a1","Name":null,"ExternalId":"ext-1"}`, "", "ext-1"),
			Entry("null ExternalId", `{"Id":"a1","Name":"Acme","ExternalId":null}`, "Acme", ""),
			Entry("both null", `{"Id":"a1","Name":null,"ExternalId":null}`, "", ""),
		)

		It("retains empty optional scalar fields and ignores unknown properties", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Id":"a1","Name":"","ExternalId":"","Other":7}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Problem).To(BeNil())
		})

		It("classifies invalid UTF-8 as a malformed field without losing the identity", func() {
			badName := string([]byte{'"', 0xff, '"'})
			build(func(w http.ResponseWriter, _ *http.Request) {
				body := listBody(0, true, `[{"Id":"a1","Name":`+badName+`,"ExternalId":"ext-1"}]`)
				_, _ = w.Write([]byte(body))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Ref.ID()).To(Equal("a1"))
			Expect(page.Accounts[0].Name).To(BeEmpty())
			Expect(page.Accounts[0].ExternalID).To(Equal("ext-1"))
			Expect(page.Accounts[0].Problem.Code).To(Equal("MALFORMED_PROVIDER_FIELD"))
			Expect(page.Accounts[0].Problem.Message).To(Equal("provider fields could not be read: Name"))
		})

		It("classifies invalid UTF-8 Id as missing and retains readable fields", func() {
			badID := string([]byte{'"', 0xff, '"'})
			build(func(w http.ResponseWriter, _ *http.Request) {
				body := listBody(0, true, `[{"Id":`+badID+`,"ExternalId":"ext-1"}]`)
				_, _ = w.Write([]byte(body))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Ref.ID()).To(BeEmpty())
			Expect(page.Accounts[0].ExternalID).To(Equal("ext-1"))
			Expect(page.Accounts[0].Problem.Code).To(Equal("MISSING_PROVIDER_ID"))
		})

		It("keeps filtering against readable fields on malformed records", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Id":"a1","Name":7,"ExternalId":"ext-1"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{ExternalID: "ext-1"}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Problem.Code).To(Equal("MALFORMED_PROVIDER_FIELD"))
		})

		It("fails instead of returning no accounts when the body is not an M360 page", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(`{"Items":[{"Id":"a1"}],"NextPage":"2"}`))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
			Expect(page.Accounts).To(BeNil())
		})

		It("searches with q and keeps only exact externalId matches", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, false, `[
					{"Id":"a1","ExternalId":"ext-1","Name":"Acme"},
					{"Id":"a2","ExternalId":"ext-10","Name":"Acme 2"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{ExternalID: "ext-1"}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect((<-queries).Get("q")).To(Equal("ext-1"))
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Ref.ID()).To(Equal("a1"))
			Expect(page.Next).To(Equal("1"), "paging must continue even after a filtered page")
		})

		It("filters by exact name and requires every set field to match", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[
					{"Id":"a1","ExternalId":"ext-1","Name":"Acme"},
					{"Id":"a2","ExternalId":"ext-2","Name":"Acme"},
					{"Id":"a3","ExternalId":"ext-3","Name":"Acme Corp"}]`)))
			})
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{Name: "Acme"}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect((<-queries).Get("q")).To(Equal("Acme"))
			Expect(page.Accounts).To(HaveLen(2))

			page, err = adapter.ListAccounts(context.Background(), billing.AccountFilter{Name: "Acme", ExternalID: "ext-2"}, billing.Page{})
			Expect(err).ToNot(HaveOccurred())
			Expect(page.Accounts).To(HaveLen(1))
			Expect(page.Accounts[0].Ref.ID()).To(Equal("a2"))
		})

		It("surfaces provider failure rather than an empty list", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(401) })
			page, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(reasonOf(err)).To(Equal(billing.ReasonUnauthorized))
			Expect(page.Accounts).To(BeNil())
		})
	})

	Describe("GetAccount and CorrelationValue", func() {
		It("reads one account by its native id and returns the matching ref", func() {
			paths := make(chan string, 1)
			build(func(w http.ResponseWriter, r *http.Request) {
				paths <- r.URL.EscapedPath()
				_, _ = w.Write([]byte(dataBody(`{"Id":"a/1","ExternalId":"ext-1","Status__r":{"Name":"Inactive"},
					"ApprovalStatus__r":{"Name":"Approved"}}`)))
			})
			ref := billing.NewAccountRef("a/1")
			acct, err := adapter.GetAccount(context.Background(), ref)
			Expect(err).ToNot(HaveOccurred())
			Expect(<-paths).To(Equal("/api/v1/external/accounts/a%2F1"))
			Expect(acct.Ref).To(Equal(ref))
			Expect(acct.ExternalID).To(Equal("ext-1"))
			Expect(acct.RawStatus).To(Equal("Inactive"))
			Expect(acct.ApprovalStatus).To(Equal("Approved"))
			Expect(acct.State).To(Equal(billing.AccountInactive), "an explicit Inactive status wins over Approved")
		})

		DescribeTable("rejects an invalid returned identity without exposing account data",
			func(idField, wantError string) {
				build(func(w http.ResponseWriter, _ *http.Request) {
					_, _ = w.Write([]byte(dataBody(`{` + idField + `"ExternalId":"foreign-correlation"}`)))
				})
				ctx := context.Background()
				ref := billing.NewAccountRef("requested-native-id")

				acct, err := adapter.GetAccount(ctx, ref)
				Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
				Expect(err).To(MatchError(wantError))
				Expect(acct).To(Equal(billing.Account{}))

				value, found, err := adapter.CorrelationValue(ctx, ref)
				Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
				Expect(err).To(MatchError(wantError))
				Expect(value).To(BeEmpty())
				Expect(found).To(BeFalse())
				Expect(fake.hits.Load()).To(Equal(int32(2)), "one GET per lookup")
			},
			Entry("missing Id", "", "billing GetAccount: MALFORMED (missing provider id)"),
			Entry("empty Id", `"Id":"",`, "billing GetAccount: MALFORMED (missing provider id)"),
			Entry("null Id", `"Id":null,`, "billing GetAccount: MALFORMED (missing provider id)"),
			Entry("non-string Id", `"Id":123,`, "billing GetAccount: MALFORMED (missing provider id)"),
			Entry("mismatched Id", `"Id":"foreign-native-id",`, "billing GetAccount: MALFORMED"),
		)

		It("accepts a null ExternalId on GetAccount as an absent value", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(dataBody(`{"Id":"a1","ExternalId":null}`)))
			})
			acct, err := adapter.GetAccount(context.Background(), billing.NewAccountRef("a1"))
			Expect(err).ToNot(HaveOccurred())
			Expect(acct.Problem).To(BeNil())
			Expect(acct.ExternalID).To(BeEmpty())
		})

		It("returns a classified error instead of a degraded account for malformed fields", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(dataBody(`{"Id":"a1","Name":7,"ExternalId":"ext-1"}`)))
			})
			acct, err := adapter.GetAccount(context.Background(), billing.NewAccountRef("a1"))
			Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
			Expect(err).To(MatchError("billing GetAccount: MALFORMED (unreadable provider field)"))
			Expect(acct).To(Equal(billing.Account{}))
		})

		It("tells a missing account (NOT_FOUND) apart from other failures", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) })
			_, err := adapter.GetAccount(context.Background(), billing.NewAccountRef("a1"))
			Expect(reasonOf(err)).To(Equal(billing.ReasonNotFound))
			_, _, err = adapter.CorrelationValue(context.Background(), billing.NewAccountRef("a1"))
			Expect(reasonOf(err)).To(Equal(billing.ReasonNotFound))
		})

		It("keeps a 404 on the account collection route as MALFORMED", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) })
			_, err := adapter.ListAccounts(context.Background(), billing.AccountFilter{}, billing.Page{})
			Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
		})

		It("reports the correlation value as present when ExternalId is set", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(dataBody(`{"Id":"a1","ExternalId":"ext-1"}`)))
			})
			v, ok, err := adapter.CorrelationValue(context.Background(), billing.NewAccountRef("a1"))
			Expect(err).ToNot(HaveOccurred())
			Expect(ok).To(BeTrue())
			Expect(v).To(Equal("ext-1"))
		})

		It("reports the correlation value as absent when ExternalId is missing", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(dataBody(`{"Id":"a1"}`))) })
			v, ok, err := adapter.CorrelationValue(context.Background(), billing.NewAccountRef("a1"))
			Expect(err).ToNot(HaveOccurred())
			Expect(ok).To(BeFalse())
			Expect(v).To(BeEmpty())
		})

		DescribeTable("preserves correlation bytes and distinguishes null or empty from nonempty reads",
			func(wireValue, want string, present bool, wantError string) {
				build(func(w http.ResponseWriter, _ *http.Request) {
					_, _ = w.Write([]byte(dataBody(`{"Id":"a1","ExternalId":` + wireValue + `}`)))
				})
				value, found, err := adapter.CorrelationValue(context.Background(), billing.NewAccountRef("a1"))
				if wantError != "" {
					Expect(reasonOf(err)).To(Equal(billing.ReasonMalformed))
					Expect(err).To(MatchError(wantError))
					Expect(value).To(BeEmpty())
					Expect(found).To(BeFalse())
					return
				}
				Expect(err).ToNot(HaveOccurred())
				Expect(value).To(Equal(want))
				Expect(found).To(Equal(present))
			},
			Entry("null is an absent field", `null`, "", false, ""),
			Entry("empty", `""`, "", false, ""),
			Entry("whitespace remains raw for the resolver to classify", `" \t"`, " \t", true, ""),
			Entry("padded established value", `" value\t"`, " value\t", true, ""),
		)

		It("propagates lookup failure from CorrelationValue", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(409) })
			_, _, err := adapter.CorrelationValue(context.Background(), billing.NewAccountRef("a1"))
			Expect(reasonOf(err)).To(Equal(billing.ReasonConflict))
		})
	})

	DescribeTable("resolves correlation evidence using only GET requests",
		func(providerValue, localValue string, matches int) {
			encoded, err := json.Marshal(providerValue)
			Expect(err).ToNot(HaveOccurred())
			row := `{"Id":"a1","ExternalId":` + string(encoded) + `}`
			build(func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/accounts/a1") {
					_, _ = w.Write([]byte(dataBody(row)))
					return
				}
				content := `[]`
				if providerValue != "" {
					content = `[` + row + `]`
				}
				_, _ = w.Write([]byte(listBody(0, true, content)))
			})
			res, err := billing.ResolveAccountCorrelationID(context.Background(), billing.AccountCorrelationInput{
				Adapter: adapter, AccountID: "ba-1", Ref: billing.NewAccountRef("a1"), LocalValue: localValue,
				LocalDuplicate: func(context.Context, string, string) (bool, error) { return false, nil },
			})
			Expect(err).ToNot(HaveOccurred())
			expectedValue := ""
			if providerValue != "" {
				expectedValue = providerValue
			} else if localValue != "" {
				expectedValue = localValue
			}
			Expect(res.Value).To(Equal(expectedValue))
			Expect(res.ProviderMatches).To(Equal(matches))
			expectedRequests := int32(2)
			if expectedValue == "" {
				expectedRequests = 1
			}
			Expect(fake.hits.Load()).To(Equal(expectedRequests))
			Expect((<-queries).Get("q")).To(BeEmpty())
			if expectedValue != "" {
				Expect((<-queries).Get("q")).To(Equal(res.Value))
			}
		},
		Entry("neither side set", "", "", 0),
		Entry("retains locally", "", " local\t", 0),
		Entry("adopts provider bytes", " provider\t", "", 1),
		Entry("retains equal bytes", " equal\t", " equal\t", 1),
	)

	Describe("HealthCheck", func() {
		It("succeeds when the account API answers", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(listBody(0, true, `[]`))) })
			Expect(adapter.HealthCheck(context.Background())).To(Succeed())
			Expect((<-queries).Get("size")).To(Equal("1"))
		})

		It("fails when the account API rejects the credential", func() {
			build(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(401) })
			Expect(reasonOf(adapter.HealthCheck(context.Background()))).To(Equal(billing.ReasonUnauthorized))
		})

		It("fails MALFORMED when a 2xx body reports failure", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(`{"success":false,"errors":[{"code":"X"}],"data":null}`))
			})
			Expect(reasonOf(adapter.HealthCheck(context.Background()))).To(Equal(billing.ReasonMalformed))
		})

		It("validates only the envelope, not account item fields", func() {
			build(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(listBody(0, true, `[{"Id":"a1","Name":7}]`)))
			})
			Expect(adapter.HealthCheck(context.Background())).To(Succeed())
		})

		It("gives up quickly on a hung provider", func() {
			build(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
			ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
			defer cancel()
			Expect(adapter.HealthCheck(ctx)).To(HaveOccurred())
		})
	})
})

var _ = It("M360 refuses to build without complete config", func() {
	_, err := New(billing.Config{}).Build()
	Expect(reasonOf(err)).To(Equal(billing.ReasonNotConfigured))
})
