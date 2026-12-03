import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import { BillingAccountState, TenantBillingAssignmentConnectionState } from '@osac/types/private';

import { billingAccountStatusLabel, billingAssignmentStatusLabel } from './billingStatusLabel';

const t = ((key: string) => key) as TFunction;

describe('billingAccountStatusLabel', () => {
  it.each([
    [BillingAccountState.ACTIVE, false, 'ready', 'Active'],
    [BillingAccountState.ACTIVE, true, 'ready', 'Already linked'],
    [BillingAccountState.INACTIVE, false, 'failed', 'Billing account inactive'],
    [BillingAccountState.INACTIVE, true, 'failed', 'Billing account inactive'],
    [BillingAccountState.UNKNOWN, false, 'unspecified', 'Billing account state unknown'],
    [undefined, false, 'unspecified', 'Billing account state unknown'],
  ])('maps state %s (linked: %s) to %s with text "%s"', (state, linked, status, text) => {
    expect(billingAccountStatusLabel(state, linked, t)).toEqual({ status, text });
  });
});

describe('billingAssignmentStatusLabel', () => {
  it.each([
    [TenantBillingAssignmentConnectionState.CONNECTED, 'ready', 'Billing connected'],
    [TenantBillingAssignmentConnectionState.FAILED, 'failed', 'Billing account not linked'],
    [TenantBillingAssignmentConnectionState.PENDING, 'progressing', 'Billing pending'],
    [TenantBillingAssignmentConnectionState.UNSPECIFIED, 'unspecified', 'Billing not linked yet'],
    [undefined, 'unspecified', 'Billing not linked yet'],
  ])('maps connection state %s to %s with text "%s"', (state, status, text) => {
    expect(billingAssignmentStatusLabel(state, t)).toEqual({ status, text });
  });
});
