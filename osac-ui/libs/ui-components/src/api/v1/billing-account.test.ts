import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { BillingAccountState, TenantBillingAssignmentConnectionState } from '@osac/types/private';

import {
  billingAccountAvailabilityLabel,
  isBillingAccountSelectable,
  tenantBillingAssignmentStateLabel,
} from './billing-account';

const t = ((key: string) => key) as TFunction;

describe('isBillingAccountSelectable', () => {
  it('allows an active account only when it is not already linked', () => {
    expect(isBillingAccountSelectable(BillingAccountState.ACTIVE, false)).toBe(true);
    expect(isBillingAccountSelectable(BillingAccountState.ACTIVE, true)).toBe(false);
  });

  it.each([BillingAccountState.INACTIVE, BillingAccountState.UNKNOWN, undefined])(
    'does not allow non-active account state %s',
    (state) => {
      expect(isBillingAccountSelectable(state, false)).toBe(false);
    },
  );
});

describe('billingAccountAvailabilityLabel', () => {
  it('labels an already-linked active account', () => {
    expect(billingAccountAvailabilityLabel(BillingAccountState.ACTIVE, true, t)).toBe(
      'Already linked',
    );
  });

  it('labels an inactive account with text', () => {
    expect(billingAccountAvailabilityLabel(BillingAccountState.INACTIVE, false, t)).toBe(
      'Billing account inactive',
    );
  });

  it('labels an inactive account as inactive even if it is already linked', () => {
    expect(billingAccountAvailabilityLabel(BillingAccountState.INACTIVE, true, t)).toBe(
      'Billing account inactive',
    );
  });

  it('labels an unknown or absent state with text', () => {
    expect(billingAccountAvailabilityLabel(BillingAccountState.UNKNOWN, false, t)).toBe(
      'Billing account state unknown',
    );
    expect(billingAccountAvailabilityLabel(undefined, false, t)).toBe(
      'Billing account state unknown',
    );
  });

  it('does not add a disabled-state label to an available account', () => {
    expect(billingAccountAvailabilityLabel(BillingAccountState.ACTIVE, false, t)).toBeUndefined();
  });
});

describe('tenantBillingAssignmentStateLabel', () => {
  it.each([
    [TenantBillingAssignmentConnectionState.PENDING, 'Billing pending'],
    [TenantBillingAssignmentConnectionState.CONNECTED, 'Billing connected'],
    [TenantBillingAssignmentConnectionState.FAILED, 'Billing account not linked'],
    [TenantBillingAssignmentConnectionState.UNSPECIFIED, 'Billing not linked yet'],
  ])('labels assignment state %s', (state, label) => {
    expect(tenantBillingAssignmentStateLabel(state, t)).toBe(label);
  });

  it('uses the not-linked label when state is absent', () => {
    expect(tenantBillingAssignmentStateLabel(undefined, t)).toBe('Billing not linked yet');
  });
});
