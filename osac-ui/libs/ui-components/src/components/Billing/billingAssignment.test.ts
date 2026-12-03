import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';

import {
  BillingAccountSchema,
  BillingAccountState,
  TenantBillingAssignmentConnectionState,
  TenantBillingAssignmentSchema,
} from '@osac/types/private';

import {
  assignmentNameForTenant,
  assignmentSelectionError,
  assignmentUpdateObject,
  billingAccountSelectOptions,
  hasPendingRemediation,
  isCurrentAssignment,
} from './billingAssignment';

const t = ((key: string) => key) as TFunction;

const RFC1123_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

const assignedFrom = timestampFromDate(new Date('2026-10-01T00:00:00Z'));
const assignedTo = timestampFromDate(new Date('2026-10-15T00:00:00Z'));

const account = (id: string, state = BillingAccountState.ACTIVE) =>
  create(BillingAccountSchema, { id, status: { displayName: id, state } });

const assignment = (
  id: string,
  tenant: string,
  accountId: string,
  overrides: {
    effectiveTo?: boolean;
    state?: TenantBillingAssignmentConnectionState;
    message?: string;
  } = {},
) =>
  create(TenantBillingAssignmentSchema, {
    id,
    metadata: { name: `billing-${tenant}`, tenant },
    spec: { billingAccount: { id: accountId } },
    status: {
      connectionState: overrides.state ?? TenantBillingAssignmentConnectionState.CONNECTED,
      effectiveFromTimestamp: assignedFrom,
      effectiveToTimestamp: overrides.effectiveTo ? assignedTo : undefined,
      message: overrides.message ?? '',
    },
  });

describe('assignmentNameForTenant', () => {
  it('builds a lowercase RFC 1123 label from the tenant ID', () => {
    expect(assignmentNameForTenant('Tenant_ABC.def')).toBe('billing-tenant-abc-def');
  });

  it('keeps the whole generated name within 63 characters', () => {
    const name = assignmentNameForTenant('a'.repeat(120));
    expect(name).toHaveLength(63);
    expect(name).toMatch(RFC1123_LABEL);
  });

  it('does not leave a trailing hyphen where the cap cuts a separator', () => {
    const name = assignmentNameForTenant(`${'a'.repeat(54)}-x`);
    expect(name).toBe(`billing-${'a'.repeat(54)}`);
    expect(name).toMatch(RFC1123_LABEL);
  });

  it('falls back to a valid label when the tenant ID has no usable characters', () => {
    expect(assignmentNameForTenant('---')).toBe('billing-tenant');
    expect(assignmentNameForTenant('')).toBe('billing-tenant');
  });
});

describe('billingAccountSelectOptions', () => {
  it('labels each account with its availability and disables accounts that cannot be selected', () => {
    const accounts = [
      account('account-a'),
      account('account-b'),
      account('account-c', BillingAccountState.INACTIVE),
      account('account-d', BillingAccountState.UNKNOWN),
    ];

    expect(
      billingAccountSelectOptions(accounts, [assignment('x', 'tenant-b', 'account-b')], t),
    ).toEqual([
      { value: 'account-a', label: 'account-a', description: undefined, isDisabled: false },
      {
        value: 'account-b',
        label: 'account-b — Already linked',
        description: 'Already linked',
        isDisabled: true,
      },
      {
        value: 'account-c',
        label: 'account-c — Billing account inactive',
        description: 'Billing account inactive',
        isDisabled: true,
      },
      {
        value: 'account-d',
        label: 'account-d — Billing account state unknown',
        description: 'Billing account state unknown',
        isDisabled: true,
      },
    ]);
  });

  it('labels an account without a display name explicitly and keeps its availability text', () => {
    const unnamed = create(BillingAccountSchema, {
      id: 'account-e',
      status: {
        state: BillingAccountState.ACTIVE,
        accountNumber: 'ACC-123',
        externalBillingAccountId: 'external-id-not-for-labels',
      },
    });
    const unnamedInactive = create(BillingAccountSchema, {
      id: 'account-f',
      status: { state: BillingAccountState.INACTIVE, accountNumber: 'ACC-456' },
    });

    const options = billingAccountSelectOptions([unnamed, unnamedInactive], [], t);
    expect(options).toEqual([
      {
        value: 'account-e',
        label: 'Name not provided by provider (ACC-123)',
        description: undefined,
        isDisabled: false,
      },
      {
        value: 'account-f',
        label: 'Name not provided by provider (ACC-456) — Billing account inactive',
        description: 'Billing account inactive',
        isDisabled: true,
      },
    ]);

    const labels = options.map((option) => option.label);
    expect(new Set(labels).size).toBe(2);
    expect(labels.join(' ')).not.toContain('account-e');
    expect(labels.join(' ')).not.toContain('account-f');
    expect(labels.join(' ')).not.toContain('external-id-not-for-labels');
  });
});

describe('assignmentUpdateObject', () => {
  it('sends only the identity, the account reference and the effective-from interval', () => {
    const current = create(TenantBillingAssignmentSchema, {
      id: 'assignment-1',
      metadata: { name: 'billing-tenant-a', tenant: 'tenant-a', project: 'project-1', version: 3 },
      spec: { billingAccount: { id: 'account-old' } },
      status: {
        connectionState: TenantBillingAssignmentConnectionState.CONNECTED,
        effectiveFromTimestamp: assignedFrom,
        message: 'provider detail that must not be sent',
      },
    });

    expect(assignmentUpdateObject(current, 'account-new')).toEqual({
      id: 'assignment-1',
      metadata: {
        name: 'billing-tenant-a',
        tenant: 'tenant-a',
        project: 'project-1',
        version: 3,
      },
      spec: { billingAccount: { id: 'account-new' } },
      status: { effectiveFromTimestamp: assignedFrom },
    });
  });
});

describe('isCurrentAssignment', () => {
  it('treats an assignment without an effective-to timestamp as current', () => {
    expect(isCurrentAssignment(assignment('a', 't', 'acc'))).toBe(true);
    expect(isCurrentAssignment(assignment('a', 't', 'acc', { effectiveTo: true }))).toBe(false);
  });
});

describe('hasPendingRemediation', () => {
  it('requires a PENDING assignment whose message starts with the stable reason prefix', () => {
    const pending = TenantBillingAssignmentConnectionState.PENDING;
    const prefix = 'BILLING_PROVIDER_CORRELATION_WRITE_UNSUPPORTED:';
    expect(
      hasPendingRemediation(
        assignment('a', 't', 'acc', { state: pending, message: `${prefix} x` }),
      ),
    ).toBe(true);
    expect(
      hasPendingRemediation(assignment('a', 't', 'acc', { state: pending, message: 'other' })),
    ).toBe(false);
    expect(
      hasPendingRemediation(
        assignment('a', 't', 'acc', {
          state: TenantBillingAssignmentConnectionState.CONNECTED,
          message: `${prefix} x`,
        }),
      ),
    ).toBe(false);
  });
});

describe('assignmentSelectionError', () => {
  const freshAccounts = [
    account('account-a'),
    account('account-b'),
    account('account-c', BillingAccountState.INACTIVE),
  ];

  it('accepts an active, unlinked account for an untethered tenant', () => {
    expect(
      assignmentSelectionError(
        freshAccounts,
        [assignment('x', 'tenant-b', 'account-b')],
        'tenant-a',
        'account-a',
      ),
    ).toBeUndefined();
  });

  it('reports an inactive or missing account as a state conflict', () => {
    expect(assignmentSelectionError(freshAccounts, [], 'tenant-a', 'account-c')).toEqual({
      kind: 'conflict',
      reasonCode: 'ACCOUNT_INACTIVE',
    });
    expect(assignmentSelectionError(freshAccounts, [], 'tenant-a', 'missing')).toEqual({
      kind: 'conflict',
      reasonCode: 'ACCOUNT_STATE_UNKNOWN',
    });
  });

  it('reports an account linked to another tenant as already bound', () => {
    expect(
      assignmentSelectionError(
        freshAccounts,
        [assignment('x', 'tenant-b', 'account-a')],
        'tenant-a',
        'account-a',
      ),
    ).toEqual({ kind: 'conflict', reasonCode: 'ACCOUNT_ALREADY_BOUND' });
  });

  it('reports a tenant that already has a current assignment on create', () => {
    expect(
      assignmentSelectionError(
        freshAccounts,
        [assignment('x', 'tenant-a', 'account-b')],
        'tenant-a',
        'account-a',
      ),
    ).toEqual({ kind: 'conflict', reasonCode: 'TENANT_ALREADY_BOUND' });
  });

  it('allows a reassign to keep the same tenant and reports a vanished assignment for retry', () => {
    const current = assignment('x', 'tenant-a', 'account-b');
    expect(
      assignmentSelectionError(freshAccounts, [current], 'tenant-a', 'account-a', 'x'),
    ).toBeUndefined();
    expect(assignmentSelectionError(freshAccounts, [], 'tenant-a', 'account-a', 'x')).toEqual({
      kind: 'conflict',
      reasonCode: 'BILLING_OPERATION_RETRY',
    });
  });
});
