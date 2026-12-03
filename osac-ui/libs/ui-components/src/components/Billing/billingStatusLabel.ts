import type { TFunction } from 'i18next';

import { BillingAccountState, TenantBillingAssignmentConnectionState } from '@osac/types/private';

import {
  billingAccountAvailabilityLabel,
  tenantBillingAssignmentStateLabel,
} from '../../api/v1/billing-account';
import type { StatusLabelProps } from '../Resource/ResourceStatusLabel';

export const billingAccountStatusLabel = (
  state: BillingAccountState | undefined,
  alreadyLinked: boolean,
  t: TFunction,
): StatusLabelProps => {
  const text = billingAccountAvailabilityLabel(state, alreadyLinked, t) ?? t('Active');
  switch (state) {
    case BillingAccountState.ACTIVE:
      return { status: 'ready', text };
    case BillingAccountState.INACTIVE:
      return { status: 'failed', text };
    default:
      return { status: 'unspecified', text };
  }
};

export const billingAssignmentStatusLabel = (
  state: TenantBillingAssignmentConnectionState | undefined,
  t: TFunction,
): StatusLabelProps => {
  const text = tenantBillingAssignmentStateLabel(state, t);
  switch (state) {
    case TenantBillingAssignmentConnectionState.CONNECTED:
      return { status: 'ready', text };
    case TenantBillingAssignmentConnectionState.FAILED:
      return { status: 'failed', text };
    case TenantBillingAssignmentConnectionState.PENDING:
      return { status: 'progressing', text };
    default:
      return { status: 'unspecified', text };
  }
};
