import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { describe, expect, it } from 'vitest';

import {
  BillingAccountSchema,
  BillingAccountState,
  TenantBillingAssignmentConnectionState,
  TenantBillingAssignmentSchema,
  TenantSchema,
  TenantState,
} from '@osac/types/private';

import { type TenantSetupBilling, getTenantSetupSteps } from './tenantSetupSteps';

const createdAt = timestampFromDate(new Date('2026-06-18T13:00:00Z'));

const makeTenant = (state = TenantState.SYNCED) =>
  create(TenantSchema, {
    id: 'tenant-a',
    metadata: { creationTimestamp: createdAt },
    status: { state, idpTenantName: 'tenant-a-idp' },
  });

const account = create(BillingAccountSchema, {
  id: 'account-a',
  status: { displayName: 'Production account', state: BillingAccountState.ACTIVE },
});

const assignment = (connectionState: TenantBillingAssignmentConnectionState) =>
  create(TenantBillingAssignmentSchema, {
    id: `assignment-${connectionState}`,
    metadata: { name: `assignment-${connectionState}`, tenant: 'tenant-a' },
    spec: { billingAccount: { id: 'account-a' } },
    status: { connectionState },
  });

const billing = (overrides: Partial<TenantSetupBilling> = {}): TenantSetupBilling => ({
  configured: true,
  isLoading: false,
  listError: undefined,
  accounts: [account],
  assignments: [],
  ...overrides,
});

describe('getTenantSetupSteps', () => {
  it('includes tenant creation and the connected account display name in mock order', () => {
    const steps = getTenantSetupSteps(
      makeTenant(),
      billing({
        assignments: [assignment(TenantBillingAssignmentConnectionState.CONNECTED)],
      }),
    );

    expect(steps.map(({ type }) => type)).toEqual([
      'tenant-created',
      'billing-account',
      'identity-provider',
    ]);
    expect(steps[0]).toMatchObject({ type: 'tenant-created', timestamp: createdAt });
    expect(steps[1]).toMatchObject({
      type: 'billing-account',
      state: { kind: 'connected', accountName: 'Production account' },
    });
    expect(steps[2]).toMatchObject({
      type: 'identity-provider',
      state: TenantState.SYNCED,
      tenantName: 'tenant-a-idp',
    });
  });

  it('preserves a pending assignment state for its billing step', () => {
    const steps = getTenantSetupSteps(
      makeTenant(),
      billing({ assignments: [assignment(TenantBillingAssignmentConnectionState.PENDING)] }),
    );

    expect(steps[1]).toMatchObject({ type: 'billing-account', state: { kind: 'pending' } });
  });

  it('uses the connected assignment account name even when its current account state is inactive', () => {
    const steps = getTenantSetupSteps(
      makeTenant(),
      billing({
        accounts: [
          create(BillingAccountSchema, {
            id: 'account-a',
            status: { displayName: 'Production account', state: BillingAccountState.INACTIVE },
          }),
        ],
        assignments: [assignment(TenantBillingAssignmentConnectionState.CONNECTED)],
      }),
    );

    expect(steps[1]).toMatchObject({
      type: 'billing-account',
      state: { kind: 'connected', accountName: 'Production account' },
    });
  });

  it('reports a tenant without a current assignment as not linked', () => {
    const steps = getTenantSetupSteps(makeTenant(), billing());

    expect(steps[1]).toMatchObject({ type: 'billing-account', state: { kind: 'not-linked' } });
  });

  it('omits the billing step when billing is not configured', () => {
    const steps = getTenantSetupSteps(
      makeTenant(),
      billing({
        configured: false,
        assignments: [assignment(TenantBillingAssignmentConnectionState.CONNECTED)],
      }),
    );

    expect(steps.map(({ type }) => type)).toEqual(['tenant-created', 'identity-provider']);
  });

  it.each([TenantState.PENDING, TenantState.FAILED])(
    'uses the tenant IDP state and name for %s',
    (state) => {
      const steps = getTenantSetupSteps(makeTenant(state), billing({ configured: false }));

      expect(steps.at(-1)).toMatchObject({
        type: 'identity-provider',
        state,
        tenantName: 'tenant-a-idp',
      });
    },
  );
});
