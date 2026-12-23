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
	"context"
	"log/slog"
	"slices"
	"sort"
	"strconv"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"

	"github.com/osac-project/osac/fulfillment-service/internal/auth"
	"github.com/osac-project/osac/fulfillment-service/internal/billing/pricing"
	"github.com/osac-project/osac/fulfillment-service/internal/utils"
	privatev1 "github.com/osac-project/osac/proto/gen/osac/private/v1"
)

const billingCoverageNoMeteredComponentsReason = "BILLING_NO_METERED_COMPONENTS"

func checkResourceBillingCoverage(ctx context.Context, gate *BillingCoverageGate, tenantID, requestID string,
	gateRequired bool, components []pricing.ComponentRequest) ([32]byte, bool, error) {
	return checkBillingCoverage(ctx, gate, requestID, tenantID, gateRequired,
		normalizedBillingComponents(components), AllowOnOutage)
}

func verifyResourceBillingCoverage(gate *BillingCoverageGate, fingerprint [32]byte, checked bool,
	tenantID string, gateRequired bool, components []pricing.ComponentRequest) error {
	return verifyBillingCoverage(gate, fingerprint, checked, tenantID, gateRequired,
		normalizedBillingComponents(components))
}

func recordNoMeteredBillingComponents(ctx context.Context, logger *slog.Logger) {
	logger.InfoContext(ctx, "Billing coverage skipped",
		slog.String("reason", billingCoverageNoMeteredComponentsReason),
		slog.String("request_id", ""),
	)
}

func billingCoverageConfiguredForTenant(gate *BillingCoverageGate, tenantID string) bool {
	return !isReservedBillingTenant(tenantID) && gate.provider.IsConfigured()
}

func billingComponentsEqual(left, right []pricing.ComponentRequest) bool {
	return resourceBillingFingerprint("", true, left) == resourceBillingFingerprint("", true, right)
}

func computeInstanceBillingInputsEqual(left, right *privatev1.ComputeInstance) bool {
	leftSpec, rightSpec := left.GetSpec(), right.GetSpec()
	if refKey(leftSpec.GetInstanceType()) != refKey(rightSpec.GetInstanceType()) ||
		!computeDiskBillingInputsEqual(leftSpec.GetBootDisk(), rightSpec.GetBootDisk()) {
		return false
	}
	leftDisks, rightDisks := leftSpec.GetAdditionalDisks().GetItems(), rightSpec.GetAdditionalDisks().GetItems()
	if len(leftDisks) != len(rightDisks) {
		return false
	}
	for index := range leftDisks {
		if !computeDiskBillingInputsEqual(leftDisks[index], rightDisks[index]) {
			return false
		}
	}
	return true
}

func computeDiskBillingInputsEqual(left, right *privatev1.ComputeInstanceDisk) bool {
	return left.HasSizeGib() == right.HasSizeGib() && left.GetSizeGib() == right.GetSizeGib() &&
		refKey(left.GetStorageTier()) == refKey(right.GetStorageTier())
}

func computeInstanceBillingDerivationError(instance *privatev1.ComputeInstance) error {
	if _, err := computeInstancePriceComponents(instance.GetSpec()); err != nil {
		return err
	}
	return status.Error(codes.InvalidArgument, "compute instance billing components could not be derived")
}

func (s *PrivateComputeInstancesServer) checkBillingCoverageForUpdate(ctx context.Context,
	current, candidate *privatev1.ComputeInstance) ([32]byte, bool, error) {
	currentComponents, err := s.computeInstanceBillingComponents(ctx, current, true)
	if err != nil {
		currentComponents = nil
	}
	candidateComponents, err := s.computeInstanceBillingComponents(ctx, candidate, true)
	if err != nil {
		if billingCoverageConfiguredForTenant(s.billingGate, candidate.GetMetadata().GetTenant()) &&
			!computeInstanceBillingInputsEqual(current, candidate) {
			return [32]byte{}, false, computeInstanceBillingDerivationError(candidate)
		}
		candidateComponents = nil
	}
	gateRequired := !billingComponentsEqual(currentComponents, candidateComponents)
	return checkResourceBillingCoverage(ctx, s.billingGate, candidate.GetMetadata().GetTenant(), "",
		gateRequired, candidateComponents)
}

func (s *PrivateComputeInstancesServer) verifyBillingCoverageForUpdate(ctx context.Context, fingerprint [32]byte,
	checked bool, current, candidate *privatev1.ComputeInstance) error {
	currentComponents, err := s.computeInstanceBillingComponents(ctx, current, false)
	if err != nil {
		if checked {
			return billingCoverageInputsChangedError()
		}
		if billingCoverageConfiguredForTenant(s.billingGate, candidate.GetMetadata().GetTenant()) &&
			!computeInstanceBillingInputsEqual(current, candidate) {
			return computeInstanceBillingDerivationError(current)
		}
		return nil
	}
	candidateComponents, err := s.computeInstanceBillingComponents(ctx, candidate, false)
	if err != nil {
		if checked {
			return billingCoverageInputsChangedError()
		}
		if billingCoverageConfiguredForTenant(s.billingGate, candidate.GetMetadata().GetTenant()) &&
			!computeInstanceBillingInputsEqual(current, candidate) {
			return computeInstanceBillingDerivationError(candidate)
		}
		return nil
	}
	gateRequired := !billingComponentsEqual(currentComponents, candidateComponents)
	return verifyResourceBillingCoverage(s.billingGate, fingerprint, checked,
		candidate.GetMetadata().GetTenant(), gateRequired, candidateComponents)
}

func clusterBillingNodeSetsEqual(left, right map[string]*privatev1.ClusterNodeSet) bool {
	if len(left) != len(right) {
		return false
	}
	for name, nodeSet := range left {
		other, ok := right[name]
		if !ok || !proto.Equal(nodeSet, other) {
			return false
		}
	}
	return true
}

func clusterBillingDerivationError(cluster *privatev1.Cluster) error {
	if _, err := clusterPriceComponents(cluster.GetSpec()); err != nil {
		return err
	}
	return status.Error(codes.InvalidArgument, "cluster billing components could not be derived")
}

func resourceBillingFingerprint(tenantID string, gateRequired bool, components []pricing.ComponentRequest) [32]byte {
	return billingCoverageInputFingerprint(tenantID, gateRequired, normalizedBillingComponents(components))
}

func normalizedBillingComponents(components []pricing.ComponentRequest) []pricing.ComponentRequest {
	normalized := slices.Clone(components)
	sort.SliceStable(normalized, func(i, j int) bool {
		return catalogPricingRequestKey(normalized[i]) < catalogPricingRequestKey(normalized[j])
	})
	return normalized
}

func (s *PrivateComputeInstancesServer) billingGateCreateComponents(ctx context.Context,
	candidate *privatev1.ComputeInstance) ([]pricing.ComponentRequest, bool, error) {
	working := proto.Clone(candidate).(*privatev1.ComputeInstance)
	spec := working.GetSpec()
	if spec.GetCatalogItem() != nil && spec.GetTemplate() != nil {
		return nil, false, status.Error(codes.InvalidArgument, "catalog_item and template are mutually exclusive")
	}

	var template *privatev1.ComputeInstanceTemplate
	if spec.GetCatalogItem() != nil {
		itemRef := spec.GetCatalogItem()
		item, err := resolveAndCanonicalizeReference(ctx, s.catalogItemsDao, working.GetMetadata(), itemRef,
			"catalog item", codes.NotFound)
		if err != nil {
			return nil, false, err
		}
		if err := validateCatalogItemForCreation(item, refKey(itemRef)); err != nil {
			return nil, false, err
		}
		if item.GetTemplate() == nil {
			return nil, false, status.Errorf(codes.InvalidArgument, "catalog item '%s' does not reference a template", refKey(itemRef))
		}
		template, err = resolveAndCanonicalizeReference(ctx, s.templatesDao, item.GetMetadata(),
			item.GetTemplate(), "template", codes.InvalidArgument)
		if err != nil {
			return nil, false, err
		}
		if err := applyComputeInstanceCatalogItemPolicies(spec, item.GetFields()); err != nil {
			return nil, false, status.Error(codes.InvalidArgument, err.Error())
		}
		parameters, err := applyCatalogItemTemplateParameterPolicies(
			utils.ComputeInstanceTemplateAdapter{ComputeInstanceTemplate: template},
			item.GetTemplateParameters(), spec.GetTemplateParameters())
		if err != nil {
			return nil, false, err
		}
		spec.SetTemplateParameters(parameters)
	} else {
		if spec.GetTemplate() == nil {
			return nil, false, status.Error(codes.InvalidArgument, "template is mandatory")
		}
		var err error
		template, err = resolveAndCanonicalizeReference(ctx, s.templatesDao, working.GetMetadata(),
			spec.GetTemplate(), "template", codes.InvalidArgument)
		if err != nil {
			return nil, false, err
		}
	}
	if err := s.applyComputeTemplate(working, template); err != nil {
		return nil, false, err
	}
	components, err := s.computeInstanceBillingComponents(ctx, working, true)
	if err != nil {
		if billingCoverageConfiguredForTenant(s.billingGate, working.GetMetadata().GetTenant()) &&
			refKey(working.GetSpec().GetInstanceType()) == "" {
			return nil, false, err
		}
		return nil, false, nil
	}
	return components, true, nil
}

func (s *PrivateComputeInstancesServer) computeInstanceBillingComponents(ctx context.Context,
	instance *privatev1.ComputeInstance, resolveNames bool) ([]pricing.ComponentRequest, error) {
	if resolveNames {
		spec := instance.GetSpec()
		if ref := spec.GetInstanceType(); ref != nil {
			name, err := billingGateReferenceName(ctx, s.instanceTypesDao,
				referenceScope{tenant: instance.GetMetadata().GetTenant(), project: instance.GetMetadata().GetProject()},
				ref, "instance type", " in spec.instance_type", codes.NotFound)
			if err != nil {
				return nil, err
			}
			ref.SetName(name)
		}
		resolveTierName := func(ref *privatev1.StorageTierReference, source string) error {
			if ref.GetName() != "" || ref.GetId() == "" {
				return nil
			}
			tier, err := resolveResourceInScope(ctx, s.storageTiersDao,
				referenceScope{tenant: auth.SharedTenant}, ref.GetId(), ref.GetName(), "storage tier", source, codes.NotFound)
			if err != nil {
				return err
			}
			ref.SetName(tier.GetMetadata().GetName())
			return nil
		}
		if bootDisk := spec.GetBootDisk(); bootDisk != nil && bootDisk.GetStorageTier() != nil {
			if err := resolveTierName(bootDisk.GetStorageTier(), " in spec.boot_disk.storage_tier"); err != nil {
				return nil, err
			}
		}
		for index, disk := range spec.GetAdditionalDisks().GetItems() {
			if ref := disk.GetStorageTier(); ref != nil {
				if err := resolveTierName(ref, " in spec.additional_disks["+strconv.Itoa(index)+"].storage_tier"); err != nil {
					return nil, err
				}
			}
		}
	}
	components, err := computeInstancePriceComponents(instance.GetSpec())
	if err != nil {
		return nil, err
	}
	return estimateComponentRequests(components), nil
}

func (s *PrivateClustersServer) billingGateCreateComponents(ctx context.Context,
	candidate *privatev1.Cluster) ([]pricing.ComponentRequest, bool, error) {
	working := proto.Clone(candidate).(*privatev1.Cluster)
	spec := working.GetSpec()
	if spec.GetCatalogItem() != nil && spec.GetTemplate() != nil {
		return nil, false, status.Error(codes.InvalidArgument, "catalog_item and template are mutually exclusive")
	}

	var template *privatev1.ClusterTemplate
	if spec.GetCatalogItem() != nil {
		itemRef := spec.GetCatalogItem()
		item, err := resolveAndCanonicalizeReference(ctx, s.catalogItemsDao, working.GetMetadata(), itemRef,
			"catalog item", codes.NotFound)
		if err != nil {
			return nil, false, err
		}
		if err := validateCatalogItemForCreation(item, refKey(itemRef)); err != nil {
			return nil, false, err
		}
		if item.GetTemplate() == nil {
			return nil, false, status.Errorf(codes.InvalidArgument, "catalog item '%s' has no template", refKey(itemRef))
		}
		template, err = resolveAndCanonicalizeReference(ctx, s.templatesDao, item.GetMetadata(),
			item.GetTemplate(), "template", codes.InvalidArgument)
		if err != nil {
			return nil, false, err
		}
		if err := applyClusterCatalogItemPolicies(spec, item.GetFields()); err != nil {
			return nil, false, status.Error(codes.InvalidArgument, err.Error())
		}
		parameters, err := applyCatalogItemTemplateParameterPolicies(
			utils.ClusterTemplateAdapter{ClusterTemplate: template},
			item.GetTemplateParameters(), spec.GetTemplateParameters())
		if err != nil {
			return nil, false, err
		}
		spec.SetTemplateParameters(parameters)
	} else {
		if spec.GetTemplate() == nil {
			return nil, false, status.Error(codes.InvalidArgument, "template is mandatory")
		}
		var err error
		template, err = resolveAndCanonicalizeReference(ctx, s.templatesDao, working.GetMetadata(),
			spec.GetTemplate(), "template", codes.InvalidArgument)
		if err != nil {
			return nil, false, err
		}
	}
	parameters, err := utils.ApplyTemplateParameterDefaultsAndValidate(
		utils.ClusterTemplateAdapter{ClusterTemplate: template}, spec.GetTemplateParameters())
	if err != nil {
		return nil, false, err
	}
	spec.SetTemplateParameters(parameters)
	utils.ApplyClusterSpecDefaults(spec, template.GetSpecDefaults())
	components, err := s.clusterBillingComponents(ctx, working, true)
	if err != nil {
		return nil, false, nil
	}
	return components, true, nil
}

func (s *PrivateClustersServer) clusterBillingComponents(ctx context.Context,
	cluster *privatev1.Cluster, resolveNames bool) ([]pricing.ComponentRequest, error) {
	if len(cluster.GetSpec().GetNodeSets()) == 0 {
		return nil, nil
	}
	if resolveNames {
		for nodeSetName, nodeSet := range cluster.GetSpec().GetNodeSets() {
			if worker := nodeSet.GetBareMetal(); worker != nil && worker.GetInstanceType() != nil {
				ref := worker.GetInstanceType()
				name, err := billingGateReferenceName(ctx, s.bareMetalInstanceTypesDao,
					referenceScope{tenant: cluster.GetMetadata().GetTenant(), project: cluster.GetMetadata().GetProject()},
					ref, "bare metal instance type", " in spec.node_sets."+nodeSetName+".bare_metal.instance_type", codes.NotFound)
				if err != nil {
					return nil, err
				}
				ref.SetName(name)
			}
			if worker := nodeSet.GetVirtualMachine(); worker != nil && worker.GetInstanceType() != nil {
				ref := worker.GetInstanceType()
				name, err := billingGateReferenceName(ctx, s.instanceTypesDao,
					referenceScope{tenant: cluster.GetMetadata().GetTenant(), project: cluster.GetMetadata().GetProject()},
					ref, "instance type", " in spec.node_sets."+nodeSetName+".virtual_machine.instance_type", codes.NotFound)
				if err != nil {
					return nil, err
				}
				ref.SetName(name)
			}
		}
	}
	components, err := clusterPriceComponents(cluster.GetSpec())
	if err != nil {
		return nil, err
	}
	return estimateComponentRequests(components), nil
}
