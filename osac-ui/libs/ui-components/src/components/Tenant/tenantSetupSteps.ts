import {
  type Tenant,
  TenantBillingAssignmentConnectionState,
  type TenantState,
} from '@osac/types/private';

import { currentTenantAssignment, tenantBillingState } from './tenantBilling';
import type { TenantBillingState } from './tenantBilling';
import type { TenantBilling } from './useTenantBilling';

export type TenantSetupBilling = Pick<
  TenantBilling,
  'configured' | 'isLoading' | 'listError' | 'accounts' | 'assignments'
>;

type TenantCreationTimestamp = NonNullable<Tenant['metadata']>['creationTimestamp'];
type TenantSetupBillingState = TenantBillingState | { kind: 'loading' } | { kind: 'error' };

type TenantSetupStep =
  | { type: 'tenant-created'; timestamp?: TenantCreationTimestamp }
  | {
      type: 'billing-account';
      state: TenantSetupBillingState;
    }
  | {
      type: 'identity-provider';
      state?: TenantState;
      tenantName?: string;
    };

export const getTenantSetupSteps = (
  tenant: Tenant,
  billing: TenantSetupBilling,
): TenantSetupStep[] => {
  const steps: TenantSetupStep[] = [
    { type: 'tenant-created', timestamp: tenant.metadata?.creationTimestamp },
  ];

  if (billing.configured) {
    let state: TenantSetupBillingState;
    if (billing.isLoading) {
      state = { kind: 'loading' };
    } else if (billing.listError) {
      state = { kind: 'error' };
    } else {
      const assignment = currentTenantAssignment(tenant.id, billing.assignments);
      const account = billing.accounts?.find(
        (candidate) => candidate.id === assignment?.spec?.billingAccount?.id,
      );
      state =
        assignment?.status?.connectionState === TenantBillingAssignmentConnectionState.CONNECTED &&
        account
          ? { kind: 'connected', accountName: account.status?.displayName ?? '' }
          : tenantBillingState(tenant.id, billing);
    }

    steps.push({ type: 'billing-account', state });
  }

  steps.push({
    type: 'identity-provider',
    state: tenant.status?.state,
    tenantName: tenant.status?.idpTenantName,
  });

  return steps;
};
