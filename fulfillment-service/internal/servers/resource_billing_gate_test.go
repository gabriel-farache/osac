/*
Copyright (c) 2026 Red Hat Inc.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License.
You may obtain a copy of the License at

  http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an
"AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific
language governing permissions and limitations under the License.
*/

package servers

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	. "github.com/onsi/ginkgo/v2/dsl/core"
	. "github.com/onsi/gomega"
	"google.golang.org/grpc/codes"
	grpcstatus "google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/fieldmaskpb"

	"github.com/osac-project/osac/fulfillment-service/internal/auth"
	"github.com/osac-project/osac/fulfillment-service/internal/billing"
	"github.com/osac-project/osac/fulfillment-service/internal/database"
	"github.com/osac-project/osac/fulfillment-service/internal/database/dao"
	"github.com/osac-project/osac/fulfillment-service/internal/testing/billingfake"
	"github.com/osac-project/osac/fulfillment-service/internal/uuid"
	privatev1 "github.com/osac-project/osac/proto/gen/osac/private/v1"
	publicv1 "github.com/osac-project/osac/proto/gen/osac/public/v1"
)

func resourceBillingContext(tenant string) context.Context {
	return jwtSubjectContext(ctx, &auth.Subject{User: "resource-billing-test", Tenant: tenant, Tenants: auth.AllTenants})
}

func resourceBillingRPCContext(tenant string) context.Context {
	return jwtSubjectContext(database.TxManagerIntoContext(context.Background(), tm),
		&auth.Subject{User: "resource-billing-race-test", Tenant: tenant, Tenants: auth.AllTenants})
}

func resourceBillingTenant() string {
	return testTenant
}

func resourceBillingAssign(tenant, providerReference string) {
	accountID := seedCatalogPricingAccount(ctx, providerReference, "USD",
		privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_ACTIVE)
	seedCatalogPricingAssignmentWithState(ctx, tenant, accountID,
		privatev1.TenantBillingAssignmentConnectionState_TENANT_BILLING_ASSIGNMENT_CONNECTION_STATE_CONNECTED)
}

func resourceBillingCoveredScenario() billingfake.Scenario {
	return estimateComputeProvider(
		[]billing.RateRow{
			{DimensionID: "instance-type", PriceMethod: "QUANTITY", UnitRate: "0.000123"},
			{DimensionID: "boot-disk-size", PriceMethod: "QUANTITY", UnitRate: "0.000123"},
		},
		[]billing.PriceableAttribute{
			{ID: "instance-type", Name: dimensionInstanceType},
			{ID: "boot-disk-size", Name: dimensionBootDiskSize},
		},
	)
}

func resourceBillingSmallOnlyScenario() billingfake.Scenario {
	return estimateComputeProvider(
		[]billing.RateRow{
			{
				DimensionID: "small-instance", PriceMethod: "QUANTITY", UnitRate: "0.000123",
				AttributeValues: []billing.AttributeValue{{Name: dimensionInstanceType, Value: "small"}},
			},
			{
				DimensionID: "boot-disk-size", PriceMethod: "QUANTITY", UnitRate: "0.000123",
				AttributeValues: []billing.AttributeValue{{Name: dimensionBootDiskSize, Value: "10"}},
			},
		},
		[]billing.PriceableAttribute{
			{ID: "small-instance", Name: dimensionInstanceType},
			{ID: "boot-disk-size", Name: dimensionBootDiskSize},
		},
	)
}

func resourceBillingClusterScenario() billingfake.Scenario {
	return billingfake.Scenario{Services: []billingfake.ServiceSpec{{
		ID: "cluster-service", Name: serviceCluster,
		Attributes: []billing.PriceableAttribute{
			{ID: "node-count", Name: dimensionNodeCount},
			{ID: "worker-type", Name: dimensionInstanceType},
		},
		Rates: map[string]billingfake.RateCardSpec{"USD": {Rows: []billing.RateRow{
			{DimensionID: "node-count", PriceMethod: "QUANTITY", UnitRate: "0.000123"},
			{DimensionID: "worker-type", PriceMethod: "QUANTITY", UnitRate: "0.000123"},
		}}},
	}}}
}

func resourceBillingComputeTemplate(tenant string) string {
	templateID := uuid.New()
	templates, err := dao.NewGenericDAO[*privatev1.ComputeInstanceTemplate]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = templates.Create().SetObject(privatev1.ComputeInstanceTemplate_builder{
		Id:       templateID,
		Metadata: privatev1.Metadata_builder{Name: "template-" + templateID[:8], Tenant: tenant}.Build(),
		Title:    "Resource billing template",
		SpecDefaults: privatev1.ComputeInstanceTemplateSpecDefaults_builder{
			DiskImage: &privatev1.DiskImageReference{Name: "test-image"},
			BootDisk: privatev1.ComputeInstanceDisk_builder{
				SizeGib:     proto.Int32(10),
				StorageTier: privatev1.StorageTierReference_builder{Name: "standard"}.Build(),
			}.Build(),
			RunStrategy: privatev1.ComputeInstanceRunStrategy_COMPUTE_INSTANCE_RUN_STRATEGY_ALWAYS.Enum(),
		}.Build(),
	}.Build()).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return templateID
}

func resourceBillingClusterTemplate(tenant string) string {
	templateID := uuid.New()
	templates, err := dao.NewGenericDAO[*privatev1.ClusterTemplate]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = templates.Create().SetObject(privatev1.ClusterTemplate_builder{
		Id:       templateID,
		Metadata: privatev1.Metadata_builder{Name: "template-" + templateID[:8], Tenant: tenant}.Build(),
		Title:    "Resource billing template",
	}.Build()).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return templateID
}

func resourceBillingReadyComputeTemplate(tenant string) (string, string) {
	network := seedReadyDefaultNetworking(tenant, 0)
	typeID := uuid.New()
	types, err := dao.NewGenericDAO[*privatev1.InstanceType]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = types.Create().SetObject(privatev1.InstanceType_builder{
		Id:       typeID,
		Metadata: privatev1.Metadata_builder{Name: "small", Tenant: tenant}.Build(),
		Spec: privatev1.InstanceTypeSpec_builder{
			Vcpus: 2, MemoryGib: 4,
			State: privatev1.InstanceTypeState_INSTANCE_TYPE_STATE_ACTIVE,
		}.Build(),
	}.Build()).Do(ctx)
	Expect(err).NotTo(HaveOccurred())

	imageName := "resource-billing-image-" + uuid.New()[:8]
	createDiskImageWithLifecycle(imageName, privatev1.DiskImageLifecycle_DISK_IMAGE_LIFECYCLE_AVAILABLE, nil)
	storageTiers, err := dao.NewGenericDAO[*privatev1.StorageTier]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = storageTiers.Create().SetObject(privatev1.StorageTier_builder{
		Id:       "standard",
		Metadata: privatev1.Metadata_builder{Name: "standard", Tenant: auth.SharedTenant}.Build(),
		Spec:     privatev1.StorageTierSpec_builder{Description: "Standard storage tier"}.Build(),
		Status: privatev1.StorageTierStatus_builder{
			State: privatev1.StorageTierState_STORAGE_TIER_STATE_ACTIVE,
		}.Build(),
	}.Build()).Do(ctx)
	Expect(err).NotTo(HaveOccurred())

	templateID := uuid.New()
	templates, err := dao.NewGenericDAO[*privatev1.ComputeInstanceTemplate]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = templates.Create().SetObject(privatev1.ComputeInstanceTemplate_builder{
		Id:       templateID,
		Metadata: privatev1.Metadata_builder{Name: "ready-template-" + templateID[:8], Tenant: tenant}.Build(),
		Title:    "Resource billing template",
		SpecDefaults: privatev1.ComputeInstanceTemplateSpecDefaults_builder{
			InstanceType: privatev1.InstanceTypeReference_builder{Id: typeID, Name: "small"}.Build(),
			DiskImage:    privatev1.DiskImageReference_builder{Id: imageName, Name: imageName}.Build(),
			BootDisk: privatev1.ComputeInstanceDisk_builder{
				SizeGib:     proto.Int32(10),
				StorageTier: privatev1.StorageTierReference_builder{Id: "standard", Name: "standard"}.Build(),
			}.Build(),
			RunStrategy: privatev1.ComputeInstanceRunStrategy_COMPUTE_INSTANCE_RUN_STRATEGY_ALWAYS.Enum(),
		}.Build(),
	}.Build()).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return templateID, network.subnetID
}

func resourceBillingComputeServer(gate *BillingCoverageGate) *ComputeInstancesServer {
	server, err := NewComputeInstancesServer().
		SetLogger(logger).
		SetAttributionLogic(attribution).
		SetTenancyLogic(tenancy).
		SetBillingCoverageGate(gate).
		Build()
	Expect(err).NotTo(HaveOccurred())
	return server
}

func resourceBillingPrivateComputeServer(gate *BillingCoverageGate) *PrivateComputeInstancesServer {
	server, err := NewPrivateComputeInstancesServer().
		SetLogger(logger).
		SetAttributionLogic(attribution).
		SetTenancyLogic(tenancy).
		SetBillingCoverageGate(gate).
		Build()
	Expect(err).NotTo(HaveOccurred())
	return server
}

func resourceBillingPrivateClusterServer(gate *BillingCoverageGate) *PrivateClustersServer {
	server, err := NewPrivateClustersServer().
		SetLogger(logger).
		SetAttributionLogic(attribution).
		SetTenancyLogic(tenancy).
		SetBillingCoverageGate(gate).
		Build()
	Expect(err).NotTo(HaveOccurred())
	return server
}

func resourceBillingClusterServer(gate *BillingCoverageGate) *ClustersServer {
	server, err := NewClustersServer().
		SetLogger(logger).
		SetAttributionLogic(attribution).
		SetTenancyLogic(tenancy).
		SetBillingCoverageGate(gate).
		Build()
	Expect(err).NotTo(HaveOccurred())
	return server
}

func resourceBillingSeedCompute(tenant, id, name, templateID, typeName string) *privatev1.ComputeInstance {
	object := privatev1.ComputeInstance_builder{
		Id:       id,
		Metadata: privatev1.Metadata_builder{Name: name, Tenant: tenant, Creator: "resource-billing-test"}.Build(),
		Spec: privatev1.ComputeInstanceSpec_builder{
			Template:     privatev1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
			InstanceType: privatev1.InstanceTypeReference_builder{Name: typeName}.Build(),
		}.Build(),
	}.Build()
	instances, err := dao.NewGenericDAO[*privatev1.ComputeInstance]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = instances.Create().SetObject(object).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return object
}

func resourceBillingSeedCluster(tenant, id, name, templateID string, size int32) *privatev1.Cluster {
	object := privatev1.Cluster_builder{
		Id:       id,
		Metadata: privatev1.Metadata_builder{Name: name, Tenant: tenant, Creator: "resource-billing-test"}.Build(),
		Spec: privatev1.ClusterSpec_builder{
			Template: privatev1.ClusterTemplateReference_builder{Id: templateID}.Build(),
			NodeSets: map[string]*privatev1.ClusterNodeSet{
				"workers": privatev1.ClusterNodeSet_builder{
					Size: proto.Int32(size),
					VirtualMachine: privatev1.ClusterVirtualMachineWorkers_builder{
						InstanceType: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
					}.Build(),
				}.Build(),
			},
		}.Build(),
	}.Build()
	clusters, err := dao.NewGenericDAO[*privatev1.Cluster]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	_, err = clusters.Create().SetObject(object).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return object
}

func resourceBillingRowCount(table, name, tenant string) int {
	var count int
	err := testPool.QueryRow(ctx, fmt.Sprintf("select count(*) from %s where name = $1 and tenant = $2", table), name, tenant).Scan(&count)
	Expect(err).NotTo(HaveOccurred())
	return count
}

func resourceBillingStoredCompute(id string) *privatev1.ComputeInstance {
	instances, err := dao.NewGenericDAO[*privatev1.ComputeInstance]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	response, err := instances.Get().SetId(id).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return response.GetObject()
}

func resourceBillingStoredCluster(id string) *privatev1.Cluster {
	clusters, err := dao.NewGenericDAO[*privatev1.Cluster]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
	Expect(err).NotTo(HaveOccurred())
	response, err := clusters.Get().SetId(id).Do(ctx)
	Expect(err).NotTo(HaveOccurred())
	return response.GetObject()
}

var _ = Describe("Resource launch billing coverage gate", func() {
	It("refuses a public direct VM create for uncovered selected values without persisting it", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingComputeTemplate(tenant)
		resourceBillingAssign(tenant, "native-account-reference")
		fake := billingfake.New(resourceBillingSmallOnlyScenario())
		server := resourceBillingComputeServer(testBillingGate(fake.Provider(), nil))
		name := "uncovered-direct-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					Template:     publicv1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
					InstanceType: publicv1.InstanceTypeReference_builder{Name: "large"}.Build(),
				}.Build(),
			}.Build(),
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_GAP"))
		Expect(fake.Count("FindServiceByName")).To(Equal(1), "the public wrapper must reach the private gate once")
		Expect(resourceBillingRowCount("compute_instances", name, tenant)).To(BeZero())
	})

	It("gates a direct VM create using the template's instance-type and disk defaults", func() {
		tenant := resourceBillingTenant()
		templateID, subnetID := resourceBillingReadyComputeTemplate(tenant)
		fake := billingfake.New(resourceBillingCoveredScenario())
		server := resourceBillingComputeServer(testBillingGate(fake.Provider(), nil))
		name := "template-default-billing-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					Template: publicv1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
					NetworkAttachments: []*publicv1.ComputeNetworkAttachment{
						publicv1.ComputeNetworkAttachment_builder{
							Subnet: publicv1.SubnetLocalReference_builder{Id: subnetID}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
		Expect(resourceBillingRowCount("compute_instances", name, tenant)).To(BeZero())
	})

	It("gates a selected catalog value instead of the item's default", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingComputeTemplate(tenant)
		itemID := uuid.New()
		items, err := dao.NewGenericDAO[*privatev1.ComputeInstanceCatalogItem]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		_, err = items.Create().SetObject(privatev1.ComputeInstanceCatalogItem_builder{
			Id:       itemID,
			Metadata: privatev1.Metadata_builder{Name: "selected-item-" + itemID[:8], Tenant: tenant}.Build(),
			Title:    "Selected value billing item",
			Template: privatev1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
			Fields: privatev1.ComputeInstanceCatalogItemFields_builder{
				InstanceType: privatev1.InstanceTypeReferenceFieldPolicy_builder{
					Editable: privatev1.EditableInstanceTypeReferenceField_builder{
						DefaultValue: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
					}.Build(),
				}.Build(),
			}.Build(),
			Published: true,
		}.Build()).Do(ctx)
		Expect(err).NotTo(HaveOccurred())
		resourceBillingAssign(tenant, "native-selected-account-reference")
		fake := billingfake.New(resourceBillingSmallOnlyScenario())
		server := resourceBillingComputeServer(testBillingGate(fake.Provider(), nil))
		name := "selected-catalog-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					CatalogItem:  publicv1.ComputeInstanceCatalogItemReference_builder{Id: itemID}.Build(),
					InstanceType: publicv1.InstanceTypeReference_builder{Name: "large"}.Build(),
				}.Build(),
			}.Build(),
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_COVERAGE_GAP"))
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
		Expect(resourceBillingRowCount("compute_instances", name, tenant)).To(BeZero())
	})

	It("refuses catalog-backed VM creation without an assignment before persisting it", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingComputeTemplate(tenant)
		itemID := uuid.New()
		items, err := dao.NewGenericDAO[*privatev1.ComputeInstanceCatalogItem]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		_, err = items.Create().SetObject(privatev1.ComputeInstanceCatalogItem_builder{
			Id:       itemID,
			Metadata: privatev1.Metadata_builder{Name: "item-" + itemID[:8], Tenant: tenant}.Build(),
			Title:    "Resource billing item",
			Template: privatev1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
			Fields: privatev1.ComputeInstanceCatalogItemFields_builder{
				InstanceType: privatev1.InstanceTypeReferenceFieldPolicy_builder{
					Locked: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
				}.Build(),
			}.Build(),
			Published: true,
		}.Build()).Do(ctx)
		Expect(err).NotTo(HaveOccurred())
		fake := billingfake.New(resourceBillingCoveredScenario())
		server := resourceBillingPrivateComputeServer(testBillingGate(fake.Provider(), nil))
		name := "unassigned-catalog-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), privatev1.ComputeInstancesCreateRequest_builder{
			Object: privatev1.ComputeInstance_builder{
				Metadata: privatev1.Metadata_builder{Name: name}.Build(),
				Spec: privatev1.ComputeInstanceSpec_builder{
					CatalogItem: privatev1.ComputeInstanceCatalogItemReference_builder{Id: itemID}.Build(),
				}.Build(),
			}.Build(),
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
		Expect(resourceBillingRowCount("compute_instances", name, tenant)).To(BeZero())
	})

	It("refuses a direct cluster create without an assignment before persisting it", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingClusterTemplate(tenant)
		fake := billingfake.New(resourceBillingCoveredScenario())
		server := resourceBillingClusterServer(testBillingGate(fake.Provider(), nil))
		name := "unassigned-cluster-" + uuid.New()[:8]
		request := publicv1.ClustersCreateRequest_builder{
			Object: publicv1.Cluster_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ClusterSpec_builder{
					Template: publicv1.ClusterTemplateReference_builder{Id: templateID}.Build(),
					NodeSets: map[string]*publicv1.ClusterNodeSet{
						"workers": publicv1.ClusterNodeSet_builder{
							Size: proto.Int32(2),
							VirtualMachine: publicv1.ClusterVirtualMachineWorkers_builder{
								InstanceType: publicv1.InstanceTypeReference_builder{Name: "small"}.Build(),
							}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build()
		response, err := server.Create(resourceBillingContext(tenant), request)

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
		Expect(resourceBillingRowCount("clusters", name, tenant)).To(BeZero())
	})

	It("records a stable no-metered-components reason without calling the provider", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingClusterTemplate(tenant)
		versions, err := dao.NewGenericDAO[*privatev1.ClusterVersion]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		_, err = versions.Create().SetObject(privatev1.ClusterVersion_builder{
			Id: uuid.New(), Metadata: privatev1.Metadata_builder{Name: "4.17.0", Tenant: tenant}.Build(),
			Spec: privatev1.ClusterVersionSpec_builder{
				Image:   "quay.io/openshift-release-dev/ocp-release:4.17.0-multi",
				Version: "4.17.0", Enabled: proto.Bool(true), IsDefault: proto.Bool(true),
				State: privatev1.ClusterVersionState_CLUSTER_VERSION_STATE_ACTIVE,
			}.Build(),
		}.Build()).Do(ctx)
		Expect(err).NotTo(HaveOccurred())

		fake := billingfake.New(resourceBillingClusterScenario())
		var output bytes.Buffer
		capturedLogger := slog.New(slog.NewJSONHandler(&output, nil))
		gate, err := NewBillingCoverageGate().SetLogger(capturedLogger).SetProvider(fake.Provider()).Build()
		Expect(err).NotTo(HaveOccurred())
		server, err := NewClustersServer().
			SetLogger(capturedLogger).
			SetAttributionLogic(attribution).
			SetTenancyLogic(tenancy).
			SetBillingCoverageGate(gate).
			Build()
		Expect(err).NotTo(HaveOccurred())
		name := "no-metered-cluster-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ClustersCreateRequest_builder{
			Object: publicv1.Cluster_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ClusterSpec_builder{
					Template: publicv1.ClusterTemplateReference_builder{Id: templateID}.Build(),
				}.Build(),
			}.Build(),
		}.Build())

		Expect(response).To(BeNil())
		Expect(priceEstimateReason(err)).To(BeEmpty())
		Expect(grpcstatus.Convert(err).Message()).NotTo(ContainSubstring("BILLING_"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
		Expect(output.String()).To(ContainSubstring("BILLING_NO_METERED_COMPONENTS"))
		Expect(output.String()).To(ContainSubstring(`"request_id":""`))
		Expect(output.String()).NotTo(ContainSubstring(tenant))
		Expect(resourceBillingRowCount("clusters", name, tenant)).To(BeZero())
	})

	It("refuses catalog-backed cluster creation without an assignment before persisting it", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingClusterTemplate(tenant)
		itemID := uuid.New()
		items, err := dao.NewGenericDAO[*privatev1.ClusterCatalogItem]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		_, err = items.Create().SetObject(privatev1.ClusterCatalogItem_builder{
			Id:       itemID,
			Metadata: privatev1.Metadata_builder{Name: "item-" + itemID[:8], Tenant: tenant}.Build(),
			Title:    "Resource billing item",
			Template: privatev1.ClusterTemplateReference_builder{Id: templateID}.Build(),
			Fields: privatev1.ClusterCatalogItemFields_builder{
				NodeSets: privatev1.ClusterNodeSetMapPolicy_builder{Locked: privatev1.ClusterNodeSetMap_builder{
					Items: map[string]*privatev1.ClusterCatalogNodeSet{
						"workers": privatev1.ClusterCatalogNodeSet_builder{
							Size: 2,
							VirtualMachine: privatev1.ClusterVirtualMachineWorkers_builder{
								InstanceType: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
							}.Build(),
						}.Build(),
					},
				}.Build()}.Build(),
			}.Build(),
			Published: true,
		}.Build()).Do(ctx)
		Expect(err).NotTo(HaveOccurred())

		fake := billingfake.New(gateCoveredScenario())
		server := resourceBillingClusterServer(testBillingGate(fake.Provider(), nil))
		name := "unassigned-catalog-cluster-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ClustersCreateRequest_builder{
			Object: publicv1.Cluster_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ClusterSpec_builder{
					CatalogItem: publicv1.ClusterCatalogItemReference_builder{Id: itemID}.Build(),
				}.Build(),
			}.Build(),
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
		Expect(resourceBillingRowCount("clusters", name, tenant)).To(BeZero())
	})

	It("allows a direct VM launch during outage and leaves start, stop, and delete ungated", func() {
		tenant := resourceBillingTenant()
		templateID, subnetID := resourceBillingReadyComputeTemplate(tenant)
		resourceBillingAssign(tenant, "native-outage-account-reference")
		fake := billingfake.New(resourceBillingCoveredScenario())
		fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: billing.ReasonTimeout})
		var output bytes.Buffer
		server := resourceBillingComputeServer(testBillingGate(fake.Provider(), &output))
		name := "outage-direct-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					Template:     publicv1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
					InstanceType: publicv1.InstanceTypeReference_builder{Name: "small"}.Build(),
					NetworkAttachments: []*publicv1.ComputeNetworkAttachment{
						publicv1.ComputeNetworkAttachment_builder{
							Subnet: publicv1.SubnetLocalReference_builder{Id: subnetID}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build())
		Expect(err).NotTo(HaveOccurred())
		Expect(response.GetObject()).NotTo(BeNil())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
		Expect(output.String()).To(ContainSubstring("BILLING_COVERAGE_UNAVAILABLE"))
		Expect(strings.Count(output.String(), "BILLING_COVERAGE_UNAVAILABLE")).To(Equal(1))
		Expect(output.String()).To(ContainSubstring(`"request_id":""`))
		Expect(output.String()).NotTo(ContainSubstring(tenant))
		Expect(output.String()).NotTo(ContainSubstring("native-outage-account-reference"))
		Expect(output.String()).NotTo(ContainSubstring("external_billing_account_id"))

		id := response.GetObject().GetId()
		for _, strategy := range []publicv1.ComputeInstanceRunStrategy{
			publicv1.ComputeInstanceRunStrategy_COMPUTE_INSTANCE_RUN_STRATEGY_HALTED,
			publicv1.ComputeInstanceRunStrategy_COMPUTE_INSTANCE_RUN_STRATEGY_ALWAYS,
		} {
			_, err = server.Update(resourceBillingContext(tenant), publicv1.ComputeInstancesUpdateRequest_builder{
				Object: publicv1.ComputeInstance_builder{
					Id:   id,
					Spec: publicv1.ComputeInstanceSpec_builder{RunStrategy: strategy.Enum()}.Build(),
				}.Build(),
				UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.run_strategy"}},
			}.Build())
			Expect(err).NotTo(HaveOccurred())
		}
		_, err = server.Delete(resourceBillingContext(tenant), publicv1.ComputeInstancesDeleteRequest_builder{Id: id}.Build())
		Expect(err).NotTo(HaveOccurred())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
	})

	It("checks fresh coverage during dry run without persisting the VM", func() {
		tenant := resourceBillingTenant()
		templateID, subnetID := resourceBillingReadyComputeTemplate(tenant)
		resourceBillingAssign(tenant, "native-dry-run-account-reference")
		fake := billingfake.New(resourceBillingCoveredScenario())
		server := resourceBillingComputeServer(testBillingGate(fake.Provider(), nil))
		name := "dry-run-direct-" + uuid.New()[:8]
		dryContext := auth.ContextWithSubject(dryRunCtx(), &auth.Subject{
			User: "resource-billing-test", Tenant: tenant, Tenants: auth.AllTenants,
		})
		response, err := server.Create(dryContext, publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					Template:     publicv1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
					InstanceType: publicv1.InstanceTypeReference_builder{Name: "small"}.Build(),
					NetworkAttachments: []*publicv1.ComputeNetworkAttachment{
						publicv1.ComputeNetworkAttachment_builder{
							Subnet: publicv1.SubnetLocalReference_builder{Id: subnetID}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build())

		Expect(err).NotTo(HaveOccurred())
		Expect(response.GetObject()).NotTo(BeNil())
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
		Expect(resourceBillingRowCount("compute_instances", name, tenant)).To(BeZero())
	})

	It("keeps normal VM validation and creation when billing is not configured", func() {
		tenant := resourceBillingTenant()
		templateID, subnetID := resourceBillingReadyComputeTemplate(tenant)
		server := resourceBillingComputeServer(disabledBillingCoverageGate())
		name := "billing-disabled-direct-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					Template:     publicv1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
					InstanceType: publicv1.InstanceTypeReference_builder{Name: "small"}.Build(),
					NetworkAttachments: []*publicv1.ComputeNetworkAttachment{
						publicv1.ComputeNetworkAttachment_builder{
							Subnet: publicv1.SubnetLocalReference_builder{Id: subnetID}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build())

		Expect(err).NotTo(HaveOccurred())
		Expect(response.GetObject()).NotTo(BeNil())
		Expect(resourceBillingStoredCompute(response.GetObject().GetId())).NotTo(BeNil())
	})

	It("rejects an empty explicit VM type instead of persisting it without a coverage check", func() {
		tenant := resourceBillingTenant()
		templateID, subnetID := resourceBillingReadyComputeTemplate(tenant)
		resourceBillingAssign(tenant, "native-empty-type-account-reference")
		fake := billingfake.New(resourceBillingCoveredScenario())
		server := resourceBillingComputeServer(testBillingGate(fake.Provider(), nil))
		name := "empty-type-direct-" + uuid.New()[:8]
		response, err := server.Create(resourceBillingContext(tenant), publicv1.ComputeInstancesCreateRequest_builder{
			Object: publicv1.ComputeInstance_builder{
				Metadata: publicv1.Metadata_builder{Name: name}.Build(),
				Spec: publicv1.ComputeInstanceSpec_builder{
					Template:     publicv1.ComputeInstanceTemplateReference_builder{Id: templateID}.Build(),
					InstanceType: &publicv1.InstanceTypeReference{},
					NetworkAttachments: []*publicv1.ComputeNetworkAttachment{
						publicv1.ComputeNetworkAttachment_builder{
							Subnet: publicv1.SubnetLocalReference_builder{Id: subnetID}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build(),
		}.Build())

		Expect(resourceBillingRowCount("compute_instances", name, tenant)).To(BeZero())
		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.InvalidArgument))
		Expect(grpcstatus.Convert(err).Message()).To(Equal("compute_instance.instance_type must be explicit"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
	})

	It("does not check coverage when deleting an existing cluster during outage", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingClusterTemplate(tenant)
		id := uuid.New()
		resourceBillingSeedCluster(tenant, id, "outage-cluster-"+id[:8], templateID, 2)
		fake := billingfake.New(gateCoveredScenario())
		fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: billing.ReasonTimeout})
		server := resourceBillingClusterServer(testBillingGate(fake.Provider(), nil))
		response, err := server.Delete(resourceBillingContext(tenant), publicv1.ClustersDeleteRequest_builder{Id: id}.Build())
		Expect(err).NotTo(HaveOccurred())
		Expect(response).NotTo(BeNil())
		Expect(fake.Count("FindServiceByName")).To(BeZero())
	})
})

var _ = Describe("Resource billable update billing coverage gate", func() {
	It("refuses a VM billable update and leaves its stored type unchanged", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingComputeTemplate(tenant)
		id := uuid.New()
		old := resourceBillingSeedCompute(tenant, id, "stored-vm-"+id[:8], templateID, "small")
		server := resourceBillingPrivateComputeServer(testBillingGate(billingfake.New(gateCoveredScenario()).Provider(), nil))
		response, err := server.Update(resourceBillingContext(tenant), privatev1.ComputeInstancesUpdateRequest_builder{
			Object: privatev1.ComputeInstance_builder{
				Id: id,
				Spec: privatev1.ComputeInstanceSpec_builder{
					InstanceType: privatev1.InstanceTypeReference_builder{Name: "large"}.Build(),
				}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.instance_type"}},
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(resourceBillingStoredCompute(id).GetSpec().GetInstanceType().GetName()).To(Equal(old.GetSpec().GetInstanceType().GetName()))
	})

	It("does not resize a VM when its merged billing components cannot be derived", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingComputeTemplate(tenant)
		types, err := dao.NewGenericDAO[*privatev1.InstanceType]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		_, err = types.Create().SetObject(privatev1.InstanceType_builder{
			Id: uuid.New(), Metadata: privatev1.Metadata_builder{Name: "large", Tenant: tenant}.Build(),
			Spec: privatev1.InstanceTypeSpec_builder{
				Vcpus: 4, MemoryGib: 8, State: privatev1.InstanceTypeState_INSTANCE_TYPE_STATE_ACTIVE,
			}.Build(),
		}.Build()).Do(ctx)
		Expect(err).NotTo(HaveOccurred())

		id := uuid.New()
		resourceBillingSeedCompute(tenant, id, "unpriced-disk-vm-"+id[:8], templateID, "small")
		instances, err := dao.NewGenericDAO[*privatev1.ComputeInstance]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		stored := resourceBillingStoredCompute(id)
		stored.GetSpec().SetAdditionalDisks(privatev1.ComputeInstanceDiskList_builder{
			Items: []*privatev1.ComputeInstanceDisk{privatev1.ComputeInstanceDisk_builder{}.Build()},
		}.Build())
		_, err = instances.Update().SetObject(stored).Do(ctx)
		Expect(err).NotTo(HaveOccurred())

		resourceBillingAssign(tenant, "native-unpriced-disk-account-reference")
		fake := billingfake.New(resourceBillingSmallOnlyScenario())
		server := resourceBillingPrivateComputeServer(testBillingGate(fake.Provider(), nil))
		response, err := server.Update(resourceBillingContext(tenant), privatev1.ComputeInstancesUpdateRequest_builder{
			Object: privatev1.ComputeInstance_builder{
				Id: id, Spec: privatev1.ComputeInstanceSpec_builder{
					InstanceType: privatev1.InstanceTypeReference_builder{Name: "large"}.Build(),
				}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.instance_type"}},
		}.Build())

		Expect(resourceBillingStoredCompute(id).GetSpec().GetInstanceType().GetName()).To(Equal("small"))
		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.InvalidArgument))
		Expect(grpcstatus.Convert(err).Message()).To(Equal("compute_instance.additional_disks[0].size_gib is required"))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
	})

	It("refuses a cluster node-count update and leaves its stored size unchanged", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingClusterTemplate(tenant)
		id := uuid.New()
		old := resourceBillingSeedCluster(tenant, id, "stored-cluster-"+id[:8], templateID, 2)
		server := resourceBillingPrivateClusterServer(testBillingGate(billingfake.New(gateCoveredScenario()).Provider(), nil))
		updated := proto.Clone(old.GetSpec().GetNodeSets()["workers"]).(*privatev1.ClusterNodeSet)
		updated.SetSize(4)
		updatedNodeSets := map[string]*privatev1.ClusterNodeSet{"workers": updated}
		response, err := server.Update(resourceBillingContext(tenant), privatev1.ClustersUpdateRequest_builder{
			Object: privatev1.Cluster_builder{
				Id:   id,
				Spec: privatev1.ClusterSpec_builder{NodeSets: updatedNodeSets}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.node_sets"}},
		}.Build())

		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.FailedPrecondition))
		Expect(priceEstimateReason(err)).To(Equal("BILLING_ACCOUNT_UNAVAILABLE"))
		Expect(resourceBillingStoredCluster(id).GetSpec().GetNodeSets()["workers"].GetSize()).To(Equal(old.GetSpec().GetNodeSets()["workers"].GetSize()))
	})

	It("does not scale a cluster whose stored worker type cannot be priced", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingClusterTemplate(tenant)
		id := uuid.New()
		resourceBillingSeedCluster(tenant, id, "unresolvable-worker-"+id[:8], templateID, 2)
		clusters, err := dao.NewGenericDAO[*privatev1.Cluster]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		stored := resourceBillingStoredCluster(id)
		workerType := stored.GetSpec().GetNodeSets()["workers"].GetVirtualMachine().GetInstanceType()
		workerType.SetId("missing-worker-type-" + uuid.New()[:8])
		workerType.SetName("")
		_, err = clusters.Update().SetObject(stored).Do(ctx)
		Expect(err).NotTo(HaveOccurred())

		resourceBillingAssign(tenant, "native-unresolvable-worker-account-reference")
		fake := billingfake.New(resourceBillingClusterScenario())
		server := resourceBillingPrivateClusterServer(testBillingGate(fake.Provider(), nil))
		updated := privatev1.ClusterNodeSet_builder{Size: proto.Int32(4)}.Build()
		response, err := server.Update(resourceBillingContext(tenant), privatev1.ClustersUpdateRequest_builder{
			Object: privatev1.Cluster_builder{
				Id:   id,
				Spec: privatev1.ClusterSpec_builder{NodeSets: map[string]*privatev1.ClusterNodeSet{"workers": updated}}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.node_sets.workers.size"}},
		}.Build())

		Expect(resourceBillingStoredCluster(id).GetSpec().GetNodeSets()["workers"].GetSize()).To(Equal(int32(2)))
		Expect(response).To(BeNil())
		Expect(grpcstatus.Code(err)).To(Equal(codes.InvalidArgument))
		Expect(fake.Count("FindServiceByName")).To(BeZero())
	})

	It("checks cluster size before row locks and aborts if a concurrent worker-type change alters the final inputs", func() {
		tenant := "resource-billing-race-" + uuid.New()
		clusterID, templateID, versionID := uuid.New(), uuid.New(), uuid.New()
		smallTypeID, largeTypeID := uuid.New(), uuid.New()
		seedInTransaction(func(seedCtx context.Context) {
			seedCatalogPricingTenant(seedCtx, tenant)
			templates, err := dao.NewGenericDAO[*privatev1.ClusterTemplate]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
			Expect(err).NotTo(HaveOccurred())
			_, err = templates.Create().SetObject(privatev1.ClusterTemplate_builder{
				Id: templateID, Metadata: privatev1.Metadata_builder{Name: "race-template", Tenant: tenant}.Build(),
				Title: "Billing race template",
			}.Build()).Do(seedCtx)
			Expect(err).NotTo(HaveOccurred())
			versions, err := dao.NewGenericDAO[*privatev1.ClusterVersion]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
			Expect(err).NotTo(HaveOccurred())
			_, err = versions.Create().SetObject(privatev1.ClusterVersion_builder{
				Id: versionID, Metadata: privatev1.Metadata_builder{Name: "4.17.0", Tenant: tenant}.Build(),
				Spec: privatev1.ClusterVersionSpec_builder{
					Image:   "quay.io/openshift-release-dev/ocp-release:4.17.0-multi",
					Version: "4.17.0", Enabled: proto.Bool(true), IsDefault: proto.Bool(true),
					State: privatev1.ClusterVersionState_CLUSTER_VERSION_STATE_ACTIVE,
				}.Build(),
			}.Build()).Do(seedCtx)
			Expect(err).NotTo(HaveOccurred())
			types, err := dao.NewGenericDAO[*privatev1.InstanceType]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
			Expect(err).NotTo(HaveOccurred())
			for _, instanceType := range []struct{ id, name string }{{smallTypeID, "small"}, {largeTypeID, "large"}} {
				_, err = types.Create().SetObject(privatev1.InstanceType_builder{
					Id: instanceType.id, Metadata: privatev1.Metadata_builder{Name: instanceType.name, Tenant: tenant}.Build(),
					Spec: privatev1.InstanceTypeSpec_builder{
						Vcpus: 2, MemoryGib: 4, State: privatev1.InstanceTypeState_INSTANCE_TYPE_STATE_ACTIVE,
					}.Build(),
				}.Build()).Do(seedCtx)
				Expect(err).NotTo(HaveOccurred())
			}
			clusters, err := dao.NewGenericDAO[*privatev1.Cluster]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
			Expect(err).NotTo(HaveOccurred())
			_, err = clusters.Create().SetObject(privatev1.Cluster_builder{
				Id:       clusterID,
				Metadata: privatev1.Metadata_builder{Name: "race-cluster", Tenant: tenant, Creator: "system"}.Build(),
				Spec: privatev1.ClusterSpec_builder{
					Template: privatev1.ClusterTemplateReference_builder{Id: templateID, Name: "race-template"}.Build(),
					Version:  privatev1.ClusterVersionReference_builder{Id: versionID, Name: "4.17.0"}.Build(),
					NodeSets: map[string]*privatev1.ClusterNodeSet{
						"workers": privatev1.ClusterNodeSet_builder{
							Size: proto.Int32(2),
							VirtualMachine: privatev1.ClusterVirtualMachineWorkers_builder{
								InstanceType: privatev1.InstanceTypeReference_builder{Id: smallTypeID, Name: "small"}.Build(),
							}.Build(),
						}.Build(),
					},
				}.Build(),
			}.Build()).Do(seedCtx)
			Expect(err).NotTo(HaveOccurred())
			accountID := seedCatalogPricingAccount(seedCtx, "native-race-account-reference", "USD",
				privatev1.BillingAccountState_BILLING_ACCOUNT_STATE_ACTIVE)
			seedCatalogPricingAssignmentWithState(seedCtx, tenant, accountID,
				privatev1.TenantBillingAssignmentConnectionState_TENANT_BILLING_ASSIGNMENT_CONNECTION_STATE_CONNECTED)
		})

		fake := billingfake.New(resourceBillingClusterScenario())
		fake.SetDelay("FindServiceByName", 3*time.Second)
		server := resourceBillingPrivateClusterServer(testBillingGate(fake.Provider(), nil))
		request := privatev1.ClustersUpdateRequest_builder{
			Object: privatev1.Cluster_builder{
				Id: clusterID,
				Spec: privatev1.ClusterSpec_builder{
					NodeSets: map[string]*privatev1.ClusterNodeSet{
						"workers": privatev1.ClusterNodeSet_builder{Size: proto.Int32(4)}.Build(),
					},
				}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.node_sets.workers.size"}},
		}.Build()
		type updateResult struct {
			response *privatev1.ClustersUpdateResponse
			err      error
		}
		updateDone := make(chan updateResult, 1)
		go func() {
			response, err := billingRPC(resourceBillingRPCContext(tenant), server.Update, request)
			updateDone <- updateResult{response: response, err: err}
		}()
		Eventually(func() int { return fake.Count("FindServiceByName") }).WithTimeout(5 * time.Second).Should(BeNumerically(">", 0))

		writeDone := make(chan error, 1)
		go func() {
			writeDone <- tm.Run(context.Background(), func(tx database.Tx) error {
				writeCtx := database.TxIntoContext(context.Background(), tx)
				clusters, err := dao.NewGenericDAO[*privatev1.Cluster]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
				if err != nil {
					return err
				}
				current, err := clusters.Get().SetId(clusterID).Do(writeCtx)
				if err != nil {
					return err
				}
				updated := proto.Clone(current.GetObject()).(*privatev1.Cluster)
				updated.GetSpec().GetNodeSets()["workers"].GetVirtualMachine().GetInstanceType().SetId(largeTypeID)
				updated.GetSpec().GetNodeSets()["workers"].GetVirtualMachine().GetInstanceType().SetName("large")
				_, err = clusters.Update().SetObject(updated).Do(writeCtx)
				return err
			})
		}()
		select {
		case err := <-writeDone:
			Expect(err).NotTo(HaveOccurred())
		case <-time.After(1500 * time.Millisecond):
			Fail("concurrent cluster update waited on the provider coverage check")
		}

		var result updateResult
		select {
		case result = <-updateDone:
		case <-time.After(10 * time.Second):
			Fail("cluster update did not finish after the provider check")
		}
		Expect(result.response).To(BeNil())
		Expect(grpcstatus.Code(result.err)).To(Equal(codes.Aborted))
		Expect(grpcstatus.Convert(result.err).Message()).To(Equal("billing coverage inputs changed; retry"))

		var stored *privatev1.Cluster
		Expect(tm.Run(context.Background(), func(tx database.Tx) error {
			clusters, err := dao.NewGenericDAO[*privatev1.Cluster]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
			if err != nil {
				return err
			}
			response, err := clusters.Get().SetId(clusterID).Do(database.TxIntoContext(context.Background(), tx))
			if err == nil {
				stored = response.GetObject()
			}
			return err
		})).To(Succeed())
		storedWorkers := stored.GetSpec().GetNodeSets()["workers"]
		Expect(storedWorkers.GetSize()).To(Equal(int32(2)))
		Expect(storedWorkers.GetVirtualMachine().GetInstanceType().GetName()).To(Equal("large"))
		Expect(fake.Count("FindServiceByName")).To(Equal(1))
	})

	It("does not call the provider for metadata-only or same-value VM updates", func() {
		tenant := resourceBillingTenant()
		templateID := resourceBillingComputeTemplate(tenant)
		typeID := uuid.New()
		types, err := dao.NewGenericDAO[*privatev1.InstanceType]().SetLogger(logger).SetTenancyLogic(tenancy).Build()
		Expect(err).NotTo(HaveOccurred())
		_, err = types.Create().SetObject(privatev1.InstanceType_builder{
			Id: typeID, Metadata: privatev1.Metadata_builder{Name: "small", Tenant: tenant}.Build(),
			Spec: privatev1.InstanceTypeSpec_builder{Vcpus: 2, MemoryGib: 4, State: privatev1.InstanceTypeState_INSTANCE_TYPE_STATE_ACTIVE}.Build(),
		}.Build()).Do(ctx)
		Expect(err).NotTo(HaveOccurred())
		id := uuid.New()
		resourceBillingSeedCompute(tenant, id, "no-op-vm-"+id[:8], templateID, "small")
		fake := billingfake.New(estimateComputeProvider(nil, nil))
		fake.SetFailure("FindServiceByName", billingfake.Failure{Reason: billing.ReasonTimeout, Times: 2})
		server := resourceBillingPrivateComputeServer(testBillingGate(fake.Provider(), nil))
		metadataResponse, metadataErr := server.Update(resourceBillingContext(tenant), privatev1.ComputeInstancesUpdateRequest_builder{
			Object: privatev1.ComputeInstance_builder{
				Id: id, Metadata: privatev1.Metadata_builder{Labels: map[string]string{"purpose": "billing-gate-test"}}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"metadata.labels"}},
		}.Build())
		Expect(metadataErr).NotTo(HaveOccurred())
		Expect(metadataResponse).NotTo(BeNil())

		sameValueResponse, sameValueErr := server.Update(resourceBillingContext(tenant), privatev1.ComputeInstancesUpdateRequest_builder{
			Object: privatev1.ComputeInstance_builder{
				Id: id, Spec: privatev1.ComputeInstanceSpec_builder{
					InstanceType: privatev1.InstanceTypeReference_builder{Name: "small"}.Build(),
				}.Build(),
			}.Build(),
			UpdateMask: &fieldmaskpb.FieldMask{Paths: []string{"spec.instance_type"}},
		}.Build())
		Expect(sameValueErr).NotTo(HaveOccurred())
		Expect(sameValueResponse).NotTo(BeNil())
		Expect(fake.Count("FindServiceByName")).To(BeZero())
	})
})
