import type { TFunction } from 'i18next';

import { BillingAccountState, TenantBillingAssignmentConnectionState } from '@osac/types/private';

export const isBillingAccountSelectable = (
  state: BillingAccountState | undefined,
  alreadyLinked: boolean,
): boolean => state === BillingAccountState.ACTIVE && !alreadyLinked;

export const billingAccountNameLabel = (displayName: string | undefined, t: TFunction): string =>
  displayName || t('Name not provided by provider');

export const billingAccountAvailabilityLabel = (
  state: BillingAccountState | undefined,
  alreadyLinked: boolean,
  t: TFunction,
): string | undefined => {
  if (state === BillingAccountState.INACTIVE) {
    return t('Billing account inactive');
  }
  if (state !== BillingAccountState.ACTIVE) {
    return t('Billing account state unknown');
  }
  if (alreadyLinked) {
    return t('Already linked');
  }
  return undefined;
};

export const tenantBillingAssignmentStateLabel = (
  state: TenantBillingAssignmentConnectionState | undefined,
  t: TFunction,
): string => {
  switch (state) {
    case TenantBillingAssignmentConnectionState.PENDING:
      return t('Billing pending');
    case TenantBillingAssignmentConnectionState.CONNECTED:
      return t('Billing connected');
    case TenantBillingAssignmentConnectionState.FAILED:
      return t('Billing account not linked');
    default:
      return t('Billing not linked yet');
  }
};
