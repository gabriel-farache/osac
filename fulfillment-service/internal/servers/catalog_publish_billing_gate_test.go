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
	"time"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/gomega"
	"google.golang.org/grpc/codes"
	grpcstatus "google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	"github.com/osac-project/osac/fulfillment-service/internal/auth"
	"github.com/osac-project/osac/fulfillment-service/internal/billing"
	"github.com/osac-project/osac/fulfillment-service/internal/database"
	"github.com/osac-project/osac/fulfillment-service/internal/database/dao"
	"github.com/osac-project/osac/fulfillment-service/internal/testing/billingfake"
	"github.com/osac-project/osac/fulfillment-service/internal/uuid"
	privatev1 "github.com/osac-project/osac/proto/gen/osac/private/v1"
)

// publishGateContext is the provider admin who publishes tenant catalog items through the handler's transaction.
func publishGateContext() context.Context {
	ctx := database.TxManagerIntoContext(context.Background(), tm)
	return jwtSubjectContext(ctx, &auth.Subject{User: "publish-gate-admin", Tenant: auth.SystemTenant, Tenants: auth.AllTenants})
}

// publishGateTenant is a fresh customer tenant with its own template and instance type, so each spec publishes into
// state no other spec sees.
func publishGateTenant() (tenant, templateID string) {
	tenant = "publish-gate-" + uuid.New()
	templateID = uuid.New()
	seedInTransaction(func(seedCtx context.Context) {
		seedCatalogPricingTenant(seedCtx, tenant)
		Expect(seedComputeCatalogItemTemplate(seedCtx, tenant, "", templateID)).To(Succeed())
		seedPublishGateInstanceType(seedCtx, tenant, "small")
	})
	return tenant, templateID
}

func seedPublishGateInstanceType(seedCtx context.Context, tenant, name string) string {
	instanceTypes, err := dao.NewGenericDAO[*privatev1.InstanceType]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).ToNot(HaveOccurred())
	id := uuid.New()
	_, err = instanceTypes.Create().SetObject(privatev1.InstanceType_builder{
		Id:       id,
		Metadata: privatev1.Metadata_builder{Name: name, Tenant: tenant}.Build(),
		Spec:     privatev1.InstanceTypeSpec_builder{Vcpus: 2, MemoryGib: 4, State: privatev1.InstanceTypeState_INSTANCE_TYPE_STATE_ACTIVE}.Build(),
	}.Build()).Do(seedCtx)
	Expect(err).ToNot(HaveOccurred())
	return id
}

// connectPublishGateTenant gives the tenant an active account in the provider, connected to it, and returns the account.
func connectPublishGateTenant(tenant, currency string) string {
	var accountID string
	seedInTransaction(func(seedCtx context.Context) {
		accountID = seedCatalogPricingAccount(seedCtx, uuid.New(), currency, privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_ACTIVE)
		seedCatalogPricingAssignmentWithState(seedCtx, tenant, accountID,
			privatev1.TenantBillingAssignmentConnectionState_TENANT_BILLING_ASSIGNMENT_CONNECTION_STATE_CONNECTED)
	})
	return accountID
}

func publishGateComputeFields(defaultValue bool) *privatev1.ComputeInstanceCatalogItemFields {
	instanceType := privatev1.InstanceTypeReferenceFieldPolicy_builder{
		Locked: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
	}.Build()
	if defaultValue {
		instanceType = privatev1.InstanceTypeReferenceFieldPolicy_builder{
			Editable: privatev1.EditableInstanceTypeReferenceField_builder{
				DefaultValue: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
			}.Build(),
		}.Build()
	}
	return privatev1.ComputeInstanceCatalogItemFields_builder{InstanceType: instanceType}.Build()
}

// createPublishGateItem creates an item the way a client does, through the handler inside the unary transaction.
func createPublishGateItem(server *PrivateComputeInstanceCatalogItemsServer, tenant, templateID string,
	published bool, fields *privatev1.ComputeInstanceCatalogItemFields) (string, error) {
	return createPublishGateItemNamed(server, tenant, "item-"+uuid.New()[:8], templateID, published, fields)
}

func createPublishGateItemNamed(server *PrivateComputeInstanceCatalogItemsServer, tenant, name, templateID string,
	published bool, fields *privatev1.ComputeInstanceCatalogItemFields) (string, error) {
	response, err := billingRPC(publishGateContext(), server.Create,
		privatev1.ComputeInstanceCatalogItemsCreateRequest_builder{
			Object: privatev1.ComputeInstanceCatalogItem_builder{
				Metadata:  privatev1.Metadata_builder{Name: name, Tenant: tenant}.Build(),
				Title:     "Publish gate item",
				Template:  privatev1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
				Fields:    fields,
				Published: published,
			}.Build(),
		}.Build())
	if err != nil {
		return "", err
	}
	return response.GetObject().GetId(), nil
}

func publishGateUpdate(server *PrivateComputeInstanceCatalogItemsServer, tenant, id string,
	published *bool, title string) (*privatev1.ComputeInstanceCatalogItemsUpdateResponse, error) {
	object := privatev1.ComputeInstanceCatalogItem_builder{Id: id}.Build()
	var paths []string
	if published != nil {
		object.SetPublished(*published)
		paths = append(paths, "published")
	}
	if title != "" {
		object.SetTitle(title)
		paths = append(paths, "title")
	}
	return billingRPC(publishGateContext(), server.Update,
		privatev1.ComputeInstanceCatalogItemsUpdateRequest_builder{
			Object:     object,
			UpdateMask: &fieldmaskpb.FieldMask{Paths: paths},
		}.Build())
}

func publishGateUpdateInstanceType(server *PrivateComputeInstanceCatalogItemsServer, id, name string) error {
	object := privatev1.ComputeInstanceCatalogItem_builder{
		Id: id,
		Fields: privatev1.ComputeInstanceCatalogItemFields_builder{
			InstanceType: privatev1.InstanceTypeReferenceFieldPolicy_builder{
				Locked: privatev1.InstanceTypeReference_builder{Name: name}.Build(),
			}.Build(),
		}.Build(),
	}.Build()
	_, err := billingRPC(publishGateContext(), server.Update,
		privatev1.ComputeInstanceCatalogItemsUpdateRequest_builder{
			Object:     object,
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"fields.instance_type"}},
		}.Build())
	return err
}

func publishGatePublish(server *PrivateComputeInstanceCatalogItemsServer, tenant, id string) error {
	published := true
	_, err := publishGateUpdate(server, tenant, id, &published, "")
	return err
}

func publishGateStoredPublished(server *PrivateComputeInstanceCatalogItemsServer, tenant, id string) bool {
	response, err := billingRPC(publishGateContext(), server.Get,
		privatev1.ComputeInstanceCatalogItemsGetRequest_builder{Id: id}.Build())
	Expect(err).ToNot(HaveOccurred())
	return response.GetObject().GetPublished()
}

func publishGateServer(gate *BillingCoverageGate) *PrivateComputeInstanceCatalogItemsServer {
	server, err := NewPrivateComputeInstanceCatalogItemsServer().
		SetLogger(logger).
		SetAttributionLogic(attribution).
		SetTenancyLogic(tenancy).
		SetBillingCoverageGate(gate).
		Build()
	Expect(err).ToNot(HaveOccurred())
	return server
}

var _ = Describe("Catalog publish billing coverage gate", func() {
	var (
		tenant     string
		templateID string
		fake       *billingfake.Fake
		server     *PrivateComputeInstanceCatalogItemsServer
	)

	BeforeEach(func() {
		tenant, templateID = publishGateTenant()
		fake = billingfake.New(gateCoveredScenario())
		server = publishGateServer(testBillingGate(fake.Provider(), nil))
	})

	It("publishes an unpublished item when the tenant's rates are current and complete", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())

		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		Expect(publishGateStoredPublished(server, tenant, id)).To(BeTrue())
	})

	It("refuses the publish and keeps the item unpublished when the tenant has no connected account", func() {
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())

		err = publishGatePublish(server, tenant, id)
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(publishGateStoredPublished(server, tenant, id)).To(BeFalse())
	})

	It("refuses a publish that creates a published item when the default configuration is a coverage gap", func() {
		connectPublishGateTenant(tenant, "USD")
		fake = billingfake.New(estimateComputeProvider(nil, nil))
		server = publishGateServer(testBillingGate(fake.Provider(), nil))

		_, err := createPublishGateItem(server, tenant, templateID, true, publishGateComputeFields(false))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_GAP"))
	})

	It("checks a published create whose metered instance type is referenced by ID", func() {
		connectPublishGateTenant(tenant, "USD")
		var instanceTypeID string
		seedInTransaction(func(seedCtx context.Context) {
			instanceTypeID = seedPublishGateInstanceType(seedCtx, tenant, "large")
		})
		fields := privatev1.ComputeInstanceCatalogItemFields_builder{
			InstanceType: privatev1.InstanceTypeReferenceFieldPolicy_builder{
				Locked: privatev1.InstanceTypeReference_builder{Id: instanceTypeID}.Build(),
			}.Build(),
		}.Build()

		id, err := createPublishGateItem(server, tenant, templateID, true, fields)
		Expect(err).ToNot(HaveOccurred())
		Expect(id).NotTo(BeEmpty())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
	})

	It("refuses the publish and keeps the item unpublished when the provider times out, and accepts a retry", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: billing.ReasonTimeout, Times: 1})

		err = publishGatePublish(server, tenant, id)
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_UNAVAILABLE"))
		Expect(publishGateStoredPublished(server, tenant, id)).To(BeFalse())

		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		Expect(publishGateStoredPublished(server, tenant, id)).To(BeTrue())
	})

	It("refuses the publish when the tenant's account became inactive after it was connected", func() {
		accountID := connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		_, err = publishGateUpdate(server, tenant, id, boolPointer(false), "")
		Expect(err).ToNot(HaveOccurred())
		setPublishGateAccountState(accountID, privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_INACTIVE)

		err = publishGatePublish(server, tenant, id)
		Expect(priceEstimateReason(err)).To(Equal("ACCOUNT_INACTIVE"))
	})

	It("does not gate an unpublish, or a descriptive edit of a published item, even when rates are gapped", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		fake = billingfake.New(estimateComputeProvider(nil, nil))
		server = publishGateServer(testBillingGate(fake.Provider(), nil))

		_, err = publishGateUpdate(server, tenant, id, nil, "renamed")
		Expect(err).ToNot(HaveOccurred())
		_, err = publishGateUpdate(server, tenant, id, boolPointer(false), "")
		Expect(err).ToNot(HaveOccurred())
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("does not gate the shared tenant, which has no billing account", func() {
		seedInTransaction(func(seedCtx context.Context) {
			Expect(seedComputeCatalogItemTemplate(seedCtx, auth.SharedTenant, "", "publish-gate-shared-template")).To(Succeed())
			seedPublishGateInstanceType(seedCtx, auth.SharedTenant, "small")
		})
		id, err := createPublishGateItem(server, auth.SharedTenant, "publish-gate-shared-template", false,
			publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())

		Expect(publishGatePublish(server, auth.SharedTenant, id)).To(Succeed())
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("gates by metadata.tenant, not by an item name that looks shared", func() {
		id, err := createPublishGateItemNamed(server, tenant, "shared-lookalike", templateID, false,
			publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())

		Expect(priceEstimateReason(publishGatePublish(server, tenant, id))).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
	})

	It("publishes without a billing check when billing is not configured", func() {
		server = publishGateServer(disabledBillingCoverageGate())
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		Expect(publishGateStoredPublished(server, tenant, id)).To(BeTrue())
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("publishes an item with no metered fields without a billing check", func() {
		id, err := createPublishGateItem(server, tenant, templateID, false, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		Expect(fake.Calls()).To(BeEmpty())
	})

	It("prices the default value of an editable field", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(true))
		Expect(err).ToNot(HaveOccurred())
		Expect(publishGatePublish(server, tenant, id)).To(Succeed())
		Expect(fake.Count("GetServiceRateCard")).To(BeNumerically(">", 0))
	})

	It("does not hold the catalog item row lock while the provider check is in flight", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		fake.SetDelay("FindServiceByName", 2*time.Second)

		publishErr := make(chan error, 1)
		go func() {
			publishErr <- publishGatePublish(server, tenant, id)
		}()
		Eventually(func() int { return fake.Count("FindServiceByName") }, 5*time.Second).Should(BeNumerically(">=", 1))

		updateDone := make(chan error, 1)
		go func() {
			_, updateErr := publishGateUpdate(server, tenant, id, nil, "renamed during provider check")
			updateDone <- updateErr
		}()
		Eventually(updateDone).WithTimeout(time.Second).Should(Receive(BeNil()))
		Expect(<-publishErr).To(Succeed())

		Expect(publishGateStoredPublished(server, tenant, id)).To(BeTrue())
		stored, err := billingRPC(publishGateContext(), server.Get,
			privatev1.ComputeInstanceCatalogItemsGetRequest_builder{Id: id}.Build())
		Expect(err).ToNot(HaveOccurred())
		Expect(stored.GetObject().GetTitle()).To(Equal("renamed during provider check"))
	})

	It("rejects a publish when a concurrent update changes its billable components", func() {
		connectPublishGateTenant(tenant, "USD")
		seedInTransaction(func(seedCtx context.Context) { seedPublishGateInstanceType(seedCtx, tenant, "large") })
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		fake.SetDelay("FindServiceByName", 2*time.Second)

		publishErr := make(chan error, 1)
		go func() {
			publishErr <- publishGatePublish(server, tenant, id)
		}()
		Eventually(func() int { return fake.Count("FindServiceByName") }, 5*time.Second).Should(BeNumerically(">=", 1))

		updateDone := make(chan error, 1)
		go func() { updateDone <- publishGateUpdateInstanceType(server, id, "large") }()
		Eventually(updateDone).WithTimeout(time.Second).Should(Receive(BeNil()))

		Expect(grpcstatus.Code(<-publishErr)).To(Equal(codes.Aborted))
		stored, err := billingRPC(publishGateContext(), server.Get,
			privatev1.ComputeInstanceCatalogItemsGetRequest_builder{Id: id}.Build())
		Expect(err).ToNot(HaveOccurred())
		Expect(stored.GetObject().GetPublished()).To(BeFalse())
		Expect(stored.GetObject().GetFields().GetInstanceType().GetLocked().GetName()).To(Equal("large"))
	})

	It("publishes after a concurrent descriptive edit without repeating the provider check", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createPublishGateItem(server, tenant, templateID, false, publishGateComputeFields(false))
		Expect(err).ToNot(HaveOccurred())
		fake.SetDelay("FindServiceByName", 2*time.Second)

		publishErr := make(chan error, 1)
		go func() {
			publishErr <- publishGatePublish(server, tenant, id)
		}()
		Eventually(func() int { return fake.Count("FindServiceByName") }, 5*time.Second).Should(BeNumerically(">=", 1))

		updateDone := make(chan error, 1)
		go func() {
			_, updateErr := publishGateUpdate(server, tenant, id, nil, "renamed during provider check")
			updateDone <- updateErr
		}()
		Eventually(updateDone).WithTimeout(time.Second).Should(Receive(BeNil()))
		Expect(<-publishErr).To(Succeed())

		Expect(fake.Count("FindServiceByName")).To(Equal(1))
		Expect(publishGateStoredPublished(server, tenant, id)).To(BeTrue())
	})
})

func boolPointer(value bool) *bool {
	return &value
}

// setPublishGateAccountState changes the state of a billing account the way the provider refresh does.
func setPublishGateAccountState(accountID string, state privatev1.BillingAccountState) {
	accounts, err := dao.NewGenericDAO[*privatev1.BillingAccount]().SetLogger(logger).
		SetTableName("billing_accounts").SetTenancyLogic(billingAccountsTenancy{}).Build()
	Expect(err).ToNot(HaveOccurred())
	seedInTransaction(func(seedCtx context.Context) {
		admin := auth.ContextWithSubject(seedCtx, &auth.Subject{User: "admin", Tenants: auth.AllTenants})
		stored, err := accounts.Get().SetId(accountID).Do(admin)
		Expect(err).ToNot(HaveOccurred())
		account := stored.GetObject()
		account.GetStatus().SetState(state)
		_, err = accounts.Update().SetObject(account).Do(admin)
		Expect(err).ToNot(HaveOccurred())
	})
}

var _ = Describe("Cluster catalog publish billing coverage gate", func() {
	var (
		tenant          string
		templateID      string
		fake            *billingfake.Fake
		server          *PrivateClusterCatalogItemsServer
		bareMetalTypeID string
	)

	clusterFields := func() *privatev1.ClusterCatalogItemFields {
		return privatev1.ClusterCatalogItemFields_builder{
			NodeSets: privatev1.ClusterNodeSetMapPolicy_builder{
				Locked: privatev1.ClusterNodeSetMap_builder{
					Items: map[string]*privatev1.ClusterCatalogNodeSet{
						"workers": privatev1.ClusterCatalogNodeSet_builder{
							Size: 2,
							BareMetal: privatev1.ClusterBareMetalWorkers_builder{
								InstanceType: privatev1.BareMetalInstanceTypeReference_builder{Name: "publish-gate-host", Shared: true}.Build(),
							}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build()
	}

	clusterScenario := func(covered bool) billingfake.Scenario {
		if !covered {
			return billingfake.Scenario{}
		}
		return billingfake.Scenario{Services: []billingfake.ServiceSpec{{
			ID: "cluster-service", Name: serviceCluster,
			Attributes: []billing.PriceableAttribute{
				{ID: "node-count", Name: dimensionNodeCount},
				{ID: "host", Name: dimensionBaremetalInstanceType},
			},
			Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{
				{DimensionID: "node-count", PriceMethod: "QUANTITY", UnitRate: "0.000001"},
				{DimensionID: "host", PriceMethod: "QUANTITY", UnitRate: "0.000002"},
			}}},
		}}}
	}

	BeforeEach(func() {
		tenant, _ = publishGateTenant()
		templateID = uuid.New()
		seedInTransaction(func(seedCtx context.Context) {
			Expect(seedClusterCatalogItemTemplate(seedCtx, tenant, "", templateID)).To(Succeed())
			instanceTypes, err := dao.NewGenericDAO[*privatev1.BareMetalInstanceType]().SetLogger(logger).
				SetTenancyLogic(tenancy).Build()
			Expect(err).ToNot(HaveOccurred())
			bareMetalTypeID = uuid.New()
			_, err = instanceTypes.Create().SetObject(privatev1.BareMetalInstanceType_builder{
				Id:       bareMetalTypeID,
				Metadata: privatev1.Metadata_builder{Name: "publish-gate-host", Tenant: auth.SharedTenant}.Build(),
			}.Build()).Do(seedCtx)
			Expect(err).ToNot(HaveOccurred())
		})
		fake = billingfake.New(clusterScenario(true))
		server = publishGateClusterServer(testBillingGate(fake.Provider(), nil))
	})

	publishCluster := func(id string) error {
		published := true
		object := privatev1.ClusterCatalogItem_builder{Id: id, Published: published}.Build()
		_, err := billingRPC(publishGateContext(), server.Update, privatev1.ClusterCatalogItemsUpdateRequest_builder{
			Object:     object,
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"published"}},
		}.Build())
		return err
	}

	createClusterWithFields := func(published bool, fields *privatev1.ClusterCatalogItemFields) (string, error) {
		response, err := billingRPC(publishGateContext(), server.Create, privatev1.ClusterCatalogItemsCreateRequest_builder{
			Object: privatev1.ClusterCatalogItem_builder{
				Metadata:  privatev1.Metadata_builder{Name: "cluster-" + uuid.New()[:8], Tenant: tenant}.Build(),
				Title:     "Publish gate cluster",
				Template:  privatev1.ClusterTemplateReference_builder{Id: templateID}.Build(),
				Fields:    fields,
				Published: published,
			}.Build(),
		}.Build())
		if err != nil {
			return "", err
		}
		return response.GetObject().GetId(), nil
	}
	createCluster := func(published bool) (string, error) {
		return createClusterWithFields(published, clusterFields())
	}

	It("publishes a cluster item whose node sets are covered by the provider", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createCluster(false)
		Expect(err).ToNot(HaveOccurred())
		Expect(publishCluster(id)).To(Succeed())
	})

	It("refuses to publish a cluster item whose node sets the provider does not price", func() {
		connectPublishGateTenant(tenant, "USD")
		fake = billingfake.New(clusterScenario(false))
		server = publishGateClusterServer(testBillingGate(fake.Provider(), nil))
		id, err := createCluster(false)
		Expect(err).ToNot(HaveOccurred())

		Expect(priceEstimateReason(publishCluster(id))).To(Equal("BILLING_COVERAGE_GAP"))
	})

	It("refuses to publish a cluster item for a tenant without a connected account", func() {
		id, err := createCluster(false)
		Expect(err).ToNot(HaveOccurred())

		Expect(priceEstimateReason(publishCluster(id))).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
	})

	It("checks coverage when a cluster item is created as published", func() {
		connectPublishGateTenant(tenant, "USD")

		id, err := createCluster(true)
		Expect(err).ToNot(HaveOccurred())
		Expect(id).NotTo(BeEmpty())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
	})

	It("checks a published cluster create whose metered instance type is referenced by ID", func() {
		connectPublishGateTenant(tenant, "USD")
		fields := privatev1.ClusterCatalogItemFields_builder{
			NodeSets: privatev1.ClusterNodeSetMapPolicy_builder{
				Locked: privatev1.ClusterNodeSetMap_builder{
					Items: map[string]*privatev1.ClusterCatalogNodeSet{
						"workers": privatev1.ClusterCatalogNodeSet_builder{
							Size: 2,
							BareMetal: privatev1.ClusterBareMetalWorkers_builder{
								InstanceType: privatev1.BareMetalInstanceTypeReference_builder{
									Id: bareMetalTypeID, Shared: true,
								}.Build(),
							}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build()

		id, err := createClusterWithFields(true, fields)
		Expect(err).ToNot(HaveOccurred())
		Expect(id).NotTo(BeEmpty())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
	})

	It("allows a concurrent cluster description update while its publish check is in flight", func() {
		connectPublishGateTenant(tenant, "USD")
		id, err := createCluster(false)
		Expect(err).ToNot(HaveOccurred())
		fake.SetDelay("FindServiceByName", 2*time.Second)

		publishErr := make(chan error, 1)
		go func() { publishErr <- publishCluster(id) }()
		Eventually(func() int { return fake.Count("FindServiceByName") }, 5*time.Second).Should(BeNumerically(">=", 1))

		updateDone := make(chan error, 1)
		go func() {
			_, updateErr := billingRPC(publishGateContext(), server.Update, privatev1.ClusterCatalogItemsUpdateRequest_builder{
				Object:     privatev1.ClusterCatalogItem_builder{Id: id, Title: "renamed during provider check"}.Build(),
				UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"title"}},
			}.Build())
			updateDone <- updateErr
		}()
		Eventually(updateDone).WithTimeout(time.Second).Should(Receive(BeNil()))
		Expect(<-publishErr).To(Succeed())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
	})
})

func publishGateClusterServer(gate *BillingCoverageGate) *PrivateClusterCatalogItemsServer {
	server, err := NewPrivateClusterCatalogItemsServer().
		SetLogger(logger).
		SetAttributionLogic(attribution).
		SetTenancyLogic(tenancy).
		SetBillingCoverageGate(gate).
		Build()
	Expect(err).ToNot(HaveOccurred())
	return server
}
