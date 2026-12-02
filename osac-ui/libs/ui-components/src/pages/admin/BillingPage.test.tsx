import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import {
  BillingAccountSchema,
  BillingAccountState,
  BillingProviderState,
  BillingProviderStatusSchema,
  TenantBillingAssignmentConnectionState,
  TenantBillingAssignmentSchema,
} from '@osac/types/private';
import type { MockTransportOverrides } from '@osac/ui-components/test-utils/createMockConnectTransport';

import { BillingPage } from './BillingPage';
import { renderWithProviders } from '../../test-utils/TestProviders';

const EXTERNAL_ID = 'ext-id-7f3a9c21';
const RAW_PROVIDER_TEXT = 'raw provider body token-9d2e';

const observed = timestampFromDate(new Date('2026-11-01T10:00:00Z'));
const assignedFrom = timestampFromDate(new Date('2026-10-01T00:00:00Z'));
const assignedTo = timestampFromDate(new Date('2026-10-15T00:00:00Z'));

const providerStatus = (state: BillingProviderState, providerKey = 'm360') =>
  create(BillingProviderStatusSchema, { state, providerKey, message: RAW_PROVIDER_TEXT });

const accounts = [
  create(BillingAccountSchema, {
    id: 'acct-active',
    status: {
      displayName: 'Development account',
      baseCurrency: 'USD',
      state: BillingAccountState.ACTIVE,
      stateObservationTimestamp: observed,
      externalBillingAccountId: EXTERNAL_ID,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-linked',
    status: {
      displayName: 'Production account',
      baseCurrency: 'GBP',
      state: BillingAccountState.ACTIVE,
      stateObservationTimestamp: observed,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-pending',
    status: {
      displayName: 'Pending account',
      baseCurrency: '',
      state: BillingAccountState.ACTIVE,
      stateObservationTimestamp: observed,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-inactive',
    status: {
      displayName: 'Legacy account',
      baseCurrency: 'EUR',
      state: BillingAccountState.INACTIVE,
      stateObservationTimestamp: observed,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-unknown',
    status: {
      displayName: 'Unclassified account',
      baseCurrency: 'EUR',
      state: BillingAccountState.UNKNOWN,
      stateObservationTimestamp: observed,
    },
  }),
];

const assignments = [
  create(TenantBillingAssignmentSchema, {
    id: 'assignment-1',
    metadata: { name: 'tenant-a-billing', tenant: 'tenant-a' },
    spec: { billingAccount: { id: 'acct-linked' } },
    status: {
      connectionState: TenantBillingAssignmentConnectionState.CONNECTED,
      effectiveFromTimestamp: assignedFrom,
    },
  }),
  create(TenantBillingAssignmentSchema, {
    id: 'assignment-2',
    metadata: { name: 'tenant-b-billing', tenant: 'tenant-b' },
    spec: { billingAccount: { id: 'acct-pending' } },
    status: {
      connectionState: TenantBillingAssignmentConnectionState.PENDING,
      effectiveFromTimestamp: assignedFrom,
    },
  }),
  create(TenantBillingAssignmentSchema, {
    id: 'assignment-3',
    metadata: { name: 'tenant-c-billing', tenant: 'tenant-c' },
    spec: { billingAccount: { id: 'acct-inactive' } },
    status: {
      connectionState: TenantBillingAssignmentConnectionState.FAILED,
      effectiveFromTimestamp: assignedFrom,
      effectiveToTimestamp: assignedTo,
    },
  }),
];

const encodeStringField = (fieldNumber: number, value: string): number[] => {
  const bytes = [...new TextEncoder().encode(value)];
  return [(fieldNumber << 3) | 2, bytes.length, ...bytes];
};

const billingError = (code: Code, reason?: string) => {
  const error = new ConnectError(RAW_PROVIDER_TEXT, code);
  if (reason) {
    const value = new Uint8Array(encodeStringField(1, reason));
    error.details = [{ type: 'google.rpc.ErrorInfo', value }] as unknown as typeof error.details;
  }
  return error;
};

const renderBillingPage = (
  overrides: MockTransportOverrides = {},
  session: { role?: 'admin' | 'tenant-admin' } = {},
) => {
  const calls = { status: 0, accounts: 0, assignments: 0 };
  renderWithProviders(<BillingPage />, {
    transportOverrides: {
      onBillingProviderStatusGet: () => {
        calls.status += 1;
        return (
          overrides.onBillingProviderStatusGet?.() ?? {
            object: providerStatus(BillingProviderState.AVAILABLE),
          }
        );
      },
      onBillingAccountsList: (req) => {
        calls.accounts += 1;
        return overrides.onBillingAccountsList?.(req) ?? { items: accounts };
      },
      onTenantBillingAssignmentsList: (req) => {
        calls.assignments += 1;
        return overrides.onTenantBillingAssignmentsList?.(req) ?? { items: assignments };
      },
    },
    session,
  });
  return calls;
};

const expectNoBillingData = () => {
  expect(document.body.textContent).not.toMatch(
    /invoice|rated transaction|draft charge|current balance/i,
  );
};

describe('BillingPage', () => {
  it('renders the provider intro, the balance notice, and summary counts when billing is available', async () => {
    renderBillingPage();

    expect(await screen.findByRole('heading', { name: 'Billing', level: 1 })).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Account status comes from M360. Linked tenants are M360 accounts with an External ID set for OSAC.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Account balances are not shown in OSAC')).toBeInTheDocument();
    expect(
      screen.getByText('OSAC uses M360 for account status and tenant linking only.'),
    ).toBeInTheDocument();

    const activeCard = screen.getByRole('article', { name: 'Active M360 accounts' });
    expect(within(activeCard).getByText('3')).toBeInTheDocument();
    const linkedCard = screen.getByRole('article', { name: 'Linked OSAC tenants' });
    expect(within(linkedCard).getByText('2')).toBeInTheDocument();
  });

  it('lists accounts with text status labels and the already-linked state', async () => {
    renderBillingPage();

    const table = await screen.findByRole('grid', { name: 'Billing accounts' });
    expect(within(table).getByRole('cell', { name: 'Development account' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: 'Active' })).toBeInTheDocument();
    expect(within(table).getAllByRole('cell', { name: 'Already linked' })).toHaveLength(2);
    expect(
      within(table).getByRole('cell', { name: 'Billing account inactive' }),
    ).toBeInTheDocument();
    expect(
      within(table).getByRole('cell', { name: 'Billing account state unknown' }),
    ).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(6);
  });

  it('shows an explicit not-provided label when the base currency is empty', async () => {
    renderBillingPage();

    const table = await screen.findByRole('grid', { name: 'Billing accounts' });
    expect(within(table).getByRole('cell', { name: 'Not provided' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: 'USD' })).toBeInTheDocument();
  });

  it('lists linked tenants with assignment state text and effective intervals', async () => {
    renderBillingPage();

    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]).getByRole('cell', { name: 'tenant-a' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Production account' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Billing connected' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Current' })).toBeInTheDocument();
    expect(within(rows[2]).getByRole('cell', { name: 'Billing pending' })).toBeInTheDocument();
    expect(
      within(rows[3]).getByRole('cell', { name: 'Billing account not linked' }),
    ).toBeInTheDocument();
    expect(within(rows[3]).queryByRole('cell', { name: 'Current' })).not.toBeInTheDocument();
  });

  it('refreshes accounts and linked tenants when Refresh is pressed', async () => {
    const calls = renderBillingPage();
    const user = userEvent.setup();
    await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    expect(calls.accounts).toBe(1);
    expect(calls.assignments).toBe(1);

    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => {
      expect(calls.accounts).toBe(2);
      expect(calls.assignments).toBe(2);
    });
  });

  it('shows a loading state while the provider status is pending', () => {
    renderBillingPage({ onBillingProviderStatusGet: () => new Promise(() => {}) });

    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('explains that billing is off and sends no account or assignment requests', async () => {
    const calls = renderBillingPage({
      onBillingProviderStatusGet: () => ({
        object: providerStatus(BillingProviderState.NOT_CONFIGURED, ''),
      }),
    });

    expect(
      await screen.findByRole('heading', { name: 'Billing is not configured' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
    expect(calls.status).toBe(1);
    expect(calls.accounts).toBe(0);
    expect(calls.assignments).toBe(0);
  });

  it('shows a provider warning without the raw provider message when the provider is unavailable', async () => {
    renderBillingPage({
      onBillingProviderStatusGet: () => ({
        object: providerStatus(BillingProviderState.UNAVAILABLE),
      }),
    });

    expect(await screen.findByText('Billing provider unavailable')).toBeInTheDocument();
    expect(screen.queryByText(RAW_PROVIDER_TEXT)).not.toBeInTheDocument();
  });

  it('shows an empty state when no accounts are discovered', async () => {
    renderBillingPage({ onBillingAccountsList: () => ({ items: [] }) });

    expect(await screen.findByText('No billing accounts found')).toBeInTheDocument();
  });

  it('explains an account list failure with only its allowlisted reason code', async () => {
    renderBillingPage({
      onBillingAccountsList: () => {
        throw billingError(Code.Unavailable, 'BILLING_PROVIDER_UNAVAILABLE');
      },
    });

    expect(
      await screen.findByRole('heading', { name: 'Could not load billing accounts' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('The billing provider is unavailable. Try again later.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Reason code: BILLING_PROVIDER_UNAVAILABLE')).toBeInTheDocument();
    expect(screen.queryByText(RAW_PROVIDER_TEXT)).not.toBeInTheDocument();
  });

  it('uses a generic explanation and no code for unlisted failures', async () => {
    renderBillingPage({
      onBillingAccountsList: () => {
        throw new ConnectError(RAW_PROVIDER_TEXT, Code.Internal);
      },
    });

    expect(
      await screen.findByText('Billing data could not be loaded. Try again later.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Reason code/)).not.toBeInTheDocument();
    expect(screen.queryByText(RAW_PROVIDER_TEXT)).not.toBeInTheDocument();
  });

  it('shows a safe status error when the provider status cannot be read', async () => {
    renderBillingPage({
      onBillingProviderStatusGet: () => {
        throw new ConnectError(RAW_PROVIDER_TEXT, Code.Internal);
      },
    });

    expect(
      await screen.findByRole('heading', { name: 'Could not check billing status' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(RAW_PROVIDER_TEXT)).not.toBeInTheDocument();
  });

  it('shows the unauthorized state when the server denies billing access', async () => {
    renderBillingPage({
      onBillingProviderStatusGet: () => {
        throw billingError(Code.PermissionDenied);
      },
    });

    expect(await screen.findByRole('heading', { name: 'Unauthorized' })).toBeInTheDocument();
    expect(screen.queryByText(RAW_PROVIDER_TEXT)).not.toBeInTheDocument();
  });

  it('shows the unauthorized state without billing requests for non-admin sessions', async () => {
    const calls = renderBillingPage({}, { role: 'tenant-admin' });

    expect(await screen.findByRole('heading', { name: 'Unauthorized' })).toBeInTheDocument();
    expect(calls.status).toBe(0);
    expect(calls.accounts).toBe(0);
    expect(calls.assignments).toBe(0);
  });

  it('never renders the external billing account id, balances, or invoice data in errors', async () => {
    renderBillingPage({
      onBillingAccountsList: () => {
        throw new ConnectError(`provider error ${EXTERNAL_ID}`, Code.Internal);
      },
    });

    await screen.findByRole('heading', { name: 'Could not load billing accounts' });
    expect(document.body.textContent).not.toContain(EXTERNAL_ID);
    expectNoBillingData();
  });

  it('never renders the external billing account id or billing data in the page', async () => {
    renderBillingPage();

    await screen.findByRole('grid', { name: 'Billing accounts' });
    expect(document.body.textContent).not.toContain(EXTERNAL_ID);
    expectNoBillingData();
  });
});
