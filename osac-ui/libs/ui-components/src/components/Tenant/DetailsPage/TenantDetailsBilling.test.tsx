import { Route, Routes } from 'react-router-dom';
import { type MessageInitShape, create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  BillingAccountSchema,
  BillingAccountState,
  BillingAccounts,
  BillingProviderState,
  BillingProviderStatusSchema,
  TenantBillingAssignmentConnectionState,
  TenantBillingAssignmentSchema,
  TenantBillingAssignments,
  type TenantBillingAssignmentsCreateRequest,
  type TenantBillingAssignmentsUpdateRequest,
  TenantSchema,
} from '@osac/types/private';
import {
  type MockTransportOverrides,
  createMockConnectTransport,
} from '@osac/ui-components/test-utils/createMockConnectTransport';

import TenantDetailsPage from './TenantDetailsPage';
import { renderWithProviders } from '../../../test-utils/TestProviders';
import { tenantDetailsPath } from '../routes';

const EXTERNAL_ID = 'ext-id-details-7f3a9c21';
const LEGACY_ID = 'LEGACY-ID-456';
const UNLINKED_ID = 'UNLINKED-ID-789';
const RAW_PROVIDER_TEXT = 'raw provider body token-9d2e';
const CONNECTED_LABEL = 'Linked M360 billing account: Production account';
const CONFLICT_COPY =
  'The External ID set in the billing provider differs from the one OSAC stored; neither side was changed. The value in the provider must equal the one shown for this account; OSAC offers no way to clear it.';

const assignedFrom = timestampFromDate(new Date('2026-10-01T00:00:00Z'));

const accounts = [
  create(BillingAccountSchema, {
    id: 'acct-prod',
    status: {
      displayName: 'Production account',
      accountNumber: 'ACC-001',
      baseCurrency: 'USD',
      state: BillingAccountState.ACTIVE,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-pending',
    status: {
      displayName: 'Pending account',
      accountNumber: 'ACC-002',
      baseCurrency: 'GBP',
      state: BillingAccountState.ACTIVE,
      externalBillingAccountId: EXTERNAL_ID,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-spare',
    status: {
      displayName: 'Spare account',
      accountNumber: 'ACC-003',
      baseCurrency: 'EUR',
      state: BillingAccountState.ACTIVE,
    },
  }),
  create(BillingAccountSchema, {
    id: 'acct-legacy',
    status: {
      displayName: 'Legacy account',
      accountNumber: 'ACC-004',
      baseCurrency: 'EUR',
      state: BillingAccountState.INACTIVE,
    },
  }),
];

const assignments = [
  create(TenantBillingAssignmentSchema, {
    id: 'a-connected',
    metadata: { name: 'billing-tenant-connected', tenant: 'tenant-connected' },
    spec: { billingAccount: { id: 'acct-prod' } },
    status: {
      connectionState: TenantBillingAssignmentConnectionState.CONNECTED,
      effectiveFromTimestamp: assignedFrom,
    },
  }),
  create(TenantBillingAssignmentSchema, {
    id: 'a-pending',
    metadata: { name: 'billing-tenant-pending', tenant: 'tenant-pending' },
    spec: { billingAccount: { id: 'acct-pending' } },
    status: {
      connectionState: TenantBillingAssignmentConnectionState.PENDING,
      effectiveFromTimestamp: assignedFrom,
      message: `BILLING_PROVIDER_CORRELATION_WRITE_UNSUPPORTED: ${RAW_PROVIDER_TEXT}`,
    },
  }),
];

const tenants = [
  create(TenantSchema, {
    id: 'tenant-connected',
    metadata: {
      name: 'connected-tenant',
      creationTimestamp: timestampFromDate(new Date('2026-06-18T13:00:00Z')),
    },
    spec: { domains: ['connected.example.com'], externalBillingId: LEGACY_ID },
  }),
  create(TenantSchema, {
    id: 'tenant-pending',
    metadata: { name: 'pending-tenant' },
    spec: { domains: ['pending.example.com'] },
  }),
  create(TenantSchema, {
    id: 'tenant-none',
    metadata: { name: 'unlinked-tenant' },
    spec: { domains: ['unlinked.example.com'], externalBillingId: UNLINKED_ID },
  }),
];

const billingError = (code: Code, reason: string) => {
  const bytes = [...new TextEncoder().encode(reason)];
  const error = new ConnectError(RAW_PROVIDER_TEXT, code);
  error.details = [
    {
      type: 'google.rpc.ErrorInfo',
      value: new Uint8Array([(1 << 3) | 2, bytes.length, ...bytes]),
    },
  ] as unknown as typeof error.details;
  return error;
};

type TenantBillingAssignmentInit = MessageInitShape<typeof TenantBillingAssignmentSchema>;

const savedAssignment = (
  object: TenantBillingAssignmentInit | undefined,
  connectionState: TenantBillingAssignmentConnectionState,
) => ({
  object: create(TenantBillingAssignmentSchema, {
    id: object?.id,
    metadata: object?.metadata,
    spec: object?.spec,
    status: { connectionState },
  }),
});

const renderDetails = (
  tenantId: string,
  {
    status = BillingProviderState.AVAILABLE,
    overrides = {},
  }: { status?: BillingProviderState; overrides?: MockTransportOverrides } = {},
) => {
  const calls = { accounts: 0, assignments: 0 };
  const creates: TenantBillingAssignmentsCreateRequest[] = [];
  const updates: TenantBillingAssignmentsUpdateRequest[] = [];
  const transport = createMockConnectTransport(
    { tenants },
    {
      onBillingProviderStatusGet: () => ({
        object: create(BillingProviderStatusSchema, { state: status, providerKey: 'm360' }),
      }),
      onBillingAccountsList: (req) => {
        calls.accounts += 1;
        return overrides.onBillingAccountsList?.(req) ?? { items: accounts };
      },
      onTenantBillingAssignmentsList: (req) => {
        calls.assignments += 1;
        return overrides.onTenantBillingAssignmentsList?.(req) ?? { items: assignments };
      },
      onTenantBillingAssignmentCreate: (req) => {
        creates.push(req);
        return (
          overrides.onTenantBillingAssignmentCreate?.(req) ??
          savedAssignment(req.object, TenantBillingAssignmentConnectionState.CONNECTED)
        );
      },
      onTenantBillingAssignmentUpdate: (req) => {
        updates.push(req);
        return (
          overrides.onTenantBillingAssignmentUpdate?.(req) ??
          savedAssignment(req.object, TenantBillingAssignmentConnectionState.CONNECTED)
        );
      },
    },
  );
  const rpcSpy = vi.spyOn(transport, 'unary');
  const view = renderWithProviders(
    <Routes>
      <Route path="/admin/tenants/:id" element={<TenantDetailsPage />} />
      <Route path="/admin/tenants/:id/edit" element={<h1>Edit tenant route</h1>} />
    </Routes>,
    { transport, routerEntries: [tenantDetailsPath(tenantId)] },
  );
  return { ...view, calls, creates, updates, rpcSpy };
};

const chooseDialogOption = async (
  user: UserEvent,
  dialog: HTMLElement,
  field: string,
  option: string,
) => {
  await user.click(within(dialog).getByRole('button', { name: field }));
  await user.click(await screen.findByRole('option', { name: new RegExp(`^${option} \\(`) }));
};

const billingRpcNames = (rpcSpy: ReturnType<typeof renderDetails>['rpcSpy']) =>
  rpcSpy.mock.calls
    .map(([method]) => `${method.parent.typeName}.${method.name.toLowerCase()}`)
    .filter((name) =>
      [BillingAccounts, TenantBillingAssignments].some((service) =>
        name.startsWith(`${service.typeName}.`),
      ),
    );

const countOccurrences = (text: string, needle: string) => text.split(needle).length - 1;

describe('TenantDetailsPage billing', () => {
  it('groups tenant status, domains, registered time, and billing under Overview', async () => {
    renderDetails('tenant-connected');

    const overview = await screen.findByRole('region', { name: 'Overview' });

    expect(within(overview).getByText('Status')).toBeInTheDocument();
    expect(within(overview).getByText('Unspecified')).toBeInTheDocument();
    expect(within(overview).getByText('Domains')).toBeInTheDocument();
    expect(within(overview).getByText('connected.example.com')).toBeInTheDocument();
    expect(within(overview).getByText('Registered')).toBeInTheDocument();
    expect(
      within(overview)
        .getAllByRole('time')
        .map((timestamp) => timestamp.getAttribute('datetime')),
    ).toContain('2026-06-18T13:00:00.000Z');
    expect(within(overview).getByText('Billing')).toBeInTheDocument();
    expect(within(overview).getByText(CONNECTED_LABEL)).toBeInTheDocument();
  });

  it('opens the Actions menu with Edit and Remove and keeps the removal confirmation', async () => {
    const user = userEvent.setup();
    renderDetails('tenant-connected');

    await user.click(await screen.findByRole('button', { name: 'Actions' }));

    expect(screen.getByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Remove' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(screen.getByRole('menuitem', { name: 'Remove' }));

    expect(await screen.findByText('Delete connected-tenant?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This permanently deletes the tenant and all its resources. This action cannot be undone.',
      ),
    ).toBeInTheDocument();
  });

  it('navigates to the tenant edit route from the Actions menu', async () => {
    const user = userEvent.setup();
    renderDetails('tenant-connected');

    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));

    expect(await screen.findByRole('heading', { name: 'Edit tenant route' })).toBeInTheDocument();
  });

  it('shows the connected account and its interval without the external ID', async () => {
    const { calls, rpcSpy } = renderDetails('tenant-connected');

    expect(await screen.findByText(CONNECTED_LABEL)).toBeInTheDocument();
    expect(screen.getByText('Effective interval')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reassign' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Link billing account' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: 'Billing assignment remediation' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('External billing ID')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(LEGACY_ID);
    expect(document.body.textContent).not.toContain(EXTERNAL_ID);
    expect(calls).toEqual({ accounts: 1, assignments: 1 });
    expect(billingRpcNames(rpcSpy).filter((name) => /\.(get|delete)$/.test(name))).toEqual([]);
  });

  it('keeps the free-text ID visible for a tenant without a current assignment', async () => {
    renderDetails('tenant-none');

    expect(await screen.findByRole('button', { name: 'Link billing account' })).toBeInTheDocument();
    expect(screen.getByText('External billing ID')).toBeInTheDocument();
    expect(screen.getByText(UNLINKED_ID)).toBeInTheDocument();
  });

  it('shows pending with the ID in the remediation panel and re-submits explicitly', async () => {
    const user = userEvent.setup();
    const { updates } = renderDetails('tenant-pending', {
      overrides: {
        onTenantBillingAssignmentUpdate: (req) =>
          savedAssignment(req.object, TenantBillingAssignmentConnectionState.PENDING),
      },
    });

    expect(await screen.findByText('Billing pending')).toBeInTheDocument();
    const panel = await screen.findByRole('region', { name: 'Billing assignment remediation' });
    expect(within(panel).getByText(EXTERNAL_ID)).toBeInTheDocument();
    expect(countOccurrences(document.body.textContent ?? '', EXTERNAL_ID)).toBe(1);
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
    expect(document.body.textContent).not.toMatch(/provider (was )?updated/i);

    await user.click(within(panel).getByRole('button', { name: 'Re-submit assignment' }));

    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0].object?.metadata?.tenant).toBe('tenant-pending');
    expect(updates[0].object?.spec?.billingAccount?.id).toBe('acct-pending');
    expect(updates[0].updateMask?.paths).toEqual(['spec.billing_account']);
    expect(await screen.findByText('Assignment re-submitted: Billing pending')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/provider (was )?updated/i);
  });

  it('leaves accounts without an account number out of the link options', async () => {
    const user = userEvent.setup();
    renderDetails('tenant-none', {
      overrides: {
        onBillingAccountsList: () => ({
          items: [
            ...accounts,
            create(BillingAccountSchema, {
              id: 'acct-unnumbered',
              status: { displayName: 'Unnumbered account', state: BillingAccountState.ACTIVE },
            }),
          ],
        }),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Link billing account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link billing account' });
    await user.click(within(dialog).getByRole('button', { name: 'Billing account' }));
    expect(await screen.findByRole('option', { name: /^Spare account \(/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Unnumbered account/ })).not.toBeInTheDocument();
  });

  it('offers Link billing account for an unlinked tenant with the tenant fixed', async () => {
    const user = userEvent.setup();
    const { creates, rpcSpy } = renderDetails('tenant-none');

    await user.click(await screen.findByRole('button', { name: 'Link billing account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link billing account' });
    expect(within(dialog).queryByRole('button', { name: 'Tenant' })).not.toBeInTheDocument();

    await chooseDialogOption(user, dialog, 'Billing account', 'Spare account');
    await user.click(within(dialog).getByRole('button', { name: 'Assign' }));

    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0].object?.metadata?.tenant).toBe('tenant-none');
    expect(creates[0].object?.spec?.billingAccount?.id).toBe('acct-spare');
    expect(await screen.findByText('Assignment saved: Billing connected')).toBeInTheDocument();
    expect(billingRpcNames(rpcSpy).filter((name) => /\.(get|delete)$/.test(name))).toEqual([]);
  });

  it('requires interval-close confirmation before reassigning a linked tenant', async () => {
    const user = userEvent.setup();
    const { updates } = renderDetails('tenant-connected');

    await user.click(await screen.findByRole('button', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reassign tenant' });
    await chooseDialogOption(user, dialog, 'Billing account', 'Spare account');
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    expect(
      within(dialog).getByText(
        'The current billing interval closes and a new interval starts now.',
      ),
    ).toBeInTheDocument();
    expect(updates).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: 'Confirm reassign' }));

    await waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0].object?.metadata?.tenant).toBe('tenant-connected');
    expect(updates[0].object?.spec?.billingAccount?.id).toBe('acct-spare');
    expect(await screen.findByText('Assignment reassigned: Billing connected')).toBeInTheDocument();
  });

  it('shows a correlation conflict with only its reason code and the fixed copy', async () => {
    const user = userEvent.setup();
    renderDetails('tenant-pending', {
      overrides: {
        onTenantBillingAssignmentUpdate: () => {
          throw billingError(Code.FailedPrecondition, 'BILLING_CORRELATION_ID_CONFLICT');
        },
      },
    });

    const panel = await screen.findByRole('region', { name: 'Billing assignment remediation' });
    await user.click(within(panel).getByRole('button', { name: 'Re-submit assignment' }));

    expect(
      await screen.findByText('Reason code: BILLING_CORRELATION_ID_CONFLICT'),
    ).toBeInTheDocument();
    const errorText = screen.getByText(CONFLICT_COPY);
    expect(errorText.closest('[data-ouia-component-type="PF6/Alert"]')?.textContent).not.toContain(
      EXTERNAL_ID,
    );
    expect(countOccurrences(document.body.textContent ?? '', EXTERNAL_ID)).toBe(1);
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
  });

  it('keeps the free-text ID and sends no billing requests when billing is off', async () => {
    const { calls, rpcSpy } = renderDetails('tenant-connected', {
      status: BillingProviderState.NOT_CONFIGURED,
    });

    expect(await screen.findByText('External billing ID')).toBeInTheDocument();
    expect(screen.getByText(LEGACY_ID)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
    expect(screen.queryByText('Effective interval')).not.toBeInTheDocument();
    expect(calls).toEqual({ accounts: 0, assignments: 0 });
    expect(billingRpcNames(rpcSpy)).toEqual([]);
  });

  it('explains permission denied for billing data and offers no billing action', async () => {
    renderDetails('tenant-connected', {
      overrides: {
        onBillingAccountsList: () => {
          throw new ConnectError('denied', Code.PermissionDenied);
        },
      },
    });

    expect(
      await screen.findByText('You do not have permission to view billing accounts.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Link billing account' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(EXTERNAL_ID);
  });
});
