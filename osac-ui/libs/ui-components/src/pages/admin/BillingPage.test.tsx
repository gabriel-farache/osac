import { create } from '@bufbuild/protobuf';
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
  TenantSchema,
} from '@osac/types/private';
import {
  type MockTransportOverrides,
  createMockConnectTransport,
} from '@osac/ui-components/test-utils/createMockConnectTransport';

import { BillingPage } from './BillingPage';
import { renderWithProviders } from '../../test-utils/TestProviders';

const EXTERNAL_ID = 'ext-id-7f3a9c21';
const RAW_PROVIDER_TEXT = 'raw provider body token-9d2e';
const PENDING_REASON = 'BILLING_PROVIDER_CORRELATION_WRITE_UNSUPPORTED';
const CONFLICT_COPY =
  'The External ID set in the billing provider differs from the one OSAC stored; neither side was changed. The value in the provider must equal the one shown for this account; OSAC offers no way to clear it.';
const AMBIGUOUS_COPY =
  'More than one billing account in the billing provider carries this External ID, or the number found was unexpected, so OSAC could not verify the link. Make sure the External ID is unique in the provider, then re-submit.';

const observed = timestampFromDate(new Date('2026-11-01T10:00:00Z'));
const assignedFrom = timestampFromDate(new Date('2026-10-01T00:00:00Z'));
const assignedTo = timestampFromDate(new Date('2026-10-15T00:00:00Z'));

const providerStatus = (state: BillingProviderState, providerKey = 'm360') =>
  create(BillingProviderStatusSchema, {
    state,
    providerKey,
    message: RAW_PROVIDER_TEXT,
  });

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

const tenants = [
  create(TenantSchema, { id: 'tenant-a', metadata: { name: 'Alpha tenant' } }),
  create(TenantSchema, { id: 'tenant-b', metadata: { name: 'Beta tenant' } }),
  create(TenantSchema, { id: 'tenant-new', metadata: { name: 'New tenant' } }),
];

const pendingAssignment = () =>
  create(TenantBillingAssignmentSchema, {
    status: {
      connectionState: TenantBillingAssignmentConnectionState.PENDING,
      effectiveFromTimestamp: assignedFrom,
      message: `${PENDING_REASON}: ${RAW_PROVIDER_TEXT} ${EXTERNAL_ID}`,
    },
    id: assignments[1].id,
    metadata: assignments[1].metadata,
    spec: assignments[1].spec,
  });

const accountWithExternalBillingAccountId = (account: (typeof accounts)[number]) =>
  create(BillingAccountSchema, {
    id: account.id,
    metadata: {
      name: account.metadata?.name,
      tenant: account.metadata?.tenant,
      version: account.metadata?.version,
    },
    status: {
      displayName: account.status?.displayName,
      accountNumber: account.status?.accountNumber,
      baseCurrency: account.status?.baseCurrency,
      state: account.status?.state,
      stateObservationTimestamp: account.status?.stateObservationTimestamp,
      externalBillingAccountId: EXTERNAL_ID,
    },
  });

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
  const calls = { status: 0, accounts: 0, assignments: 0, tenants: 0 };
  const transport = createMockConnectTransport(
    {},
    {
      onTenantList: (req) => {
        calls.tenants += 1;
        return (
          overrides.onTenantList?.(req) ?? {
            items: tenants,
            size: tenants.length,
            total: tenants.length,
          }
        );
      },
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
      onTenantBillingAssignmentCreate: (req) =>
        overrides.onTenantBillingAssignmentCreate?.(req) ?? { object: req.object },
      onTenantBillingAssignmentUpdate: (req) =>
        overrides.onTenantBillingAssignmentUpdate?.(req) ?? { object: req.object },
    },
  );
  const rpcSpy = vi.spyOn(transport, 'unary');
  renderWithProviders(<BillingPage />, {
    transport,
    session,
  });
  return Object.assign(calls, { rpcSpy });
};

const openAssignDialog = async (user: UserEvent) => {
  await user.click(await screen.findByRole('button', { name: 'Assign tenant' }));
  return screen.findByRole('dialog', { name: 'Assign tenant' });
};

const chooseOption = async (user: UserEvent, fieldName: string, optionName: string) => {
  await user.click(screen.getByRole('button', { name: fieldName }));
  await user.click(await screen.findByRole('option', { name: optionName }));
};

const chooseNewAssignment = async (user: UserEvent) => {
  await chooseOption(user, 'Billing account', 'Development account');
  await user.type(screen.getByRole('textbox', { name: 'Search tenants' }), 'New');
  await chooseOption(user, 'Tenant', 'New tenant');
};

const expectNoBillingData = () => {
  expect(document.body.textContent).not.toMatch(
    /invoice|rated transaction|draft charge|current balance/i,
  );
};

const countExternalId = (text: string | null | undefined) =>
  (text ?? '').split(EXTERNAL_ID).length - 1;

const expectExternalIdOnlyIn = (...scopes: HTMLElement[]) => {
  expect(countExternalId(document.body.textContent)).toBe(
    scopes.reduce((count, scope) => count + countExternalId(scope.textContent), 0),
  );
};

const accountsTable = () => screen.getByRole('grid', { name: 'Billing accounts', hidden: true });

const expandAccountsSection = async (user: UserEvent) => {
  await user.click(await screen.findByRole('button', { name: /^Billing accounts/ }));
};

const expandAccountsTable = async (user: UserEvent) => {
  await expandAccountsSection(user);
  return screen.findByRole('grid', { name: 'Billing accounts' });
};

const remediationPanel = () =>
  screen.getByRole('region', { name: 'Billing assignment remediation' });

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

  it('shows a decorative icon before the name of each summary card', async () => {
    renderBillingPage();

    for (const name of ['Active M360 accounts', 'Linked OSAC tenants']) {
      const card = await screen.findByRole('article', { name });
      const icon = card.querySelector('svg');
      expect(icon).toHaveAttribute('aria-hidden', 'true');
      expect(icon?.compareDocumentPosition(within(card).getByText(name))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }
  });

  it('places the two summary cards side by side at half width from medium screens up', async () => {
    renderBillingPage();

    const activeItem = (
      await screen.findByRole('article', { name: 'Active M360 accounts' })
    ).closest('.pf-v6-l-grid__item');
    const linkedItem = screen
      .getByRole('article', { name: 'Linked OSAC tenants' })
      .closest('.pf-v6-l-grid__item');
    expect(activeItem).toHaveClass('pf-m-6-col-on-md');
    expect(linkedItem).toHaveClass('pf-m-6-col-on-md');
    expect(activeItem?.parentElement).toHaveClass('pf-v6-l-grid');
    expect(activeItem?.parentElement).toBe(linkedItem?.parentElement);
  });

  it('collapses the billing accounts section by default and expands it on click', async () => {
    const user = userEvent.setup();
    const calls = renderBillingPage();

    const toggle = await screen.findByRole('button', { name: 'Billing accounts (5)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(accountsTable()).not.toBeVisible();
    expect(calls.accounts).toBe(1);

    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByRole('grid', { name: 'Billing accounts' })).toBeVisible();
    expect(calls.accounts).toBe(1);
  });

  it('lists accounts with plain state labels', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    const table = await expandAccountsTable(user);
    expect(within(table).getByRole('cell', { name: 'Development account' })).toBeInTheDocument();
    expect(within(table).getAllByRole('cell', { name: 'Active' })).toHaveLength(3);
    expect(within(table).getByRole('cell', { name: 'Inactive' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: 'Unknown' })).toBeInTheDocument();
    expect(
      within(table).queryByText(/Already linked|account inactive|state unknown/),
    ).not.toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    within(table)
      .getAllByText('Active')
      .forEach((label) => expect(label.closest('.pf-v6-c-label')).toHaveClass('pf-m-green'));
    expect(within(table).getByText('Inactive').closest('.pf-v6-c-label')).toHaveClass('pf-m-red');
    expect(within(table).getByText('Unknown').closest('.pf-v6-c-label')).not.toHaveClass(
      'pf-m-green',
      'pf-m-red',
    );
  });

  it('shows an explicit not-provided label when the base currency is empty', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    const table = await expandAccountsTable(user);
    expect(within(table).getByRole('cell', { name: 'Not provided' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: 'USD' })).toBeInTheDocument();
  });

  it('shows the external billing account ID in the accounts table, or a dash when none is stored', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    const table = await expandAccountsTable(user);
    expect(within(table).getByRole('columnheader', { name: 'External ID' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: EXTERNAL_ID })).toBeInTheDocument();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[1].textContent)).toEqual([
      EXTERNAL_ID,
      '—',
      '—',
      '—',
      '—',
    ]);
  });

  it('shows provider account numbers in the accounts and linked-tenants tables', async () => {
    const user = userEvent.setup();
    renderBillingPage({
      onBillingAccountsList: () => ({
        items: accounts.map((account) =>
          create(BillingAccountSchema, {
            id: account.id,
            status: {
              displayName: account.status?.displayName,
              baseCurrency: account.status?.baseCurrency,
              state: account.status?.state,
              stateObservationTimestamp: account.status?.stateObservationTimestamp,
              externalBillingAccountId: account.status?.externalBillingAccountId,
              accountNumber:
                account.id === 'acct-active'
                  ? 'ACC-001'
                  : account.id === 'acct-linked'
                    ? 'ACC-002'
                    : undefined,
            },
          }),
        ),
      }),
    });

    const table = await expandAccountsTable(user);
    expect(within(table).getByRole('columnheader', { name: 'Account number' })).toBeInTheDocument();
    const accountRows = within(table).getAllByRole('row').slice(1);
    expect(within(accountRows[0]).getAllByRole('cell')[2]).toHaveTextContent('ACC-001');
    expect(within(accountRows[2]).getAllByRole('cell')[2]).toHaveTextContent('—');

    const linkedTenants = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    expect(
      within(linkedTenants).getByRole('columnheader', { name: 'Account number' }),
    ).toBeInTheDocument();
    const linkedRows = within(linkedTenants).getAllByRole('row').slice(1);
    expect(within(linkedRows[0]).getAllByRole('cell')[2]).toHaveTextContent('ACC-002');
    expect(within(linkedRows[1]).getAllByRole('cell')[2]).toHaveTextContent('—');
  });

  it('leaves accounts without a display name out of the table, counts and account options', async () => {
    const user = userEvent.setup();
    renderBillingPage({
      onBillingAccountsList: () => ({
        items: [
          ...accounts,
          create(BillingAccountSchema, {
            id: 'acct-unnamed',
            status: { baseCurrency: 'USD', state: BillingAccountState.ACTIVE },
          }),
          create(BillingAccountSchema, {
            id: 'acct-blank',
            status: { displayName: '   ', state: BillingAccountState.ACTIVE },
          }),
        ],
      }),
    });

    const table = await expandAccountsTable(user);
    expect(within(table).getAllByRole('row')).toHaveLength(6);
    expect(screen.getByRole('button', { name: 'Billing accounts (5)' })).toBeInTheDocument();
    const activeCard = screen.getByRole('article', { name: 'Active M360 accounts' });
    expect(within(activeCard).getByText('3')).toBeInTheDocument();

    await openAssignDialog(user);
    await user.click(screen.getByRole('button', { name: 'Billing account' }));
    expect(await screen.findAllByRole('option')).toHaveLength(5);
    expect(document.body.textContent).not.toContain('Name not provided');
    expectExternalIdOnlyIn(accountsTable());
  });

  it('shows a dash instead of crashing when an assignment points to a filtered account', async () => {
    renderBillingPage({
      onBillingAccountsList: () => ({
        items: accounts.filter((account) => account.id !== 'acct-linked'),
      }),
    });

    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('—');
    expect(cells[2]).toHaveTextContent('—');
    expect(within(table).getByRole('cell', { name: 'Billing connected' })).toBeInTheDocument();
  });

  it('lists linked tenants with assignment state text and effective intervals', async () => {
    renderBillingPage();

    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]).getByRole('cell', { name: 'Alpha tenant' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Production account' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Billing connected' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('cell', { name: 'Current' })).toBeInTheDocument();
    expect(within(rows[2]).getByRole('cell', { name: 'Billing pending' })).toBeInTheDocument();
    expect(
      within(rows[3]).getByRole('cell', { name: 'Billing account not linked' }),
    ).toBeInTheDocument();
    expect(within(rows[3]).queryByRole('cell', { name: 'Current' })).not.toBeInTheDocument();
    expect(within(rows[3]).getByRole('cell', { name: 'tenant-c' })).toBeInTheDocument();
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

  it('places Refresh below the Linked OSAC tenants heading and keeps Assign tenant on the heading row', async () => {
    renderBillingPage();

    const heading = await screen.findByRole('heading', { name: 'Linked OSAC tenants', level: 2 });
    const headingRow = heading.closest('.pf-v6-l-flex');
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect(headingRow).toContainElement(screen.getByRole('button', { name: 'Assign tenant' }));
    expect(headingRow).not.toContainElement(refresh);
    expect(heading.compareDocumentPosition(refresh)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    expect(refresh.compareDocumentPosition(table)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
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
    expect(calls.tenants).toBe(0);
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
    const user = userEvent.setup();
    renderBillingPage({ onBillingAccountsList: () => ({ items: [] }) });

    await expandAccountsSection(user);
    expect(await screen.findByText('No billing accounts found')).toBeInTheDocument();
  });

  it('explains an account list failure with only its allowlisted reason code', async () => {
    const user = userEvent.setup();
    renderBillingPage({
      onBillingAccountsList: () => {
        throw billingError(Code.Unavailable, 'BILLING_PROVIDER_UNAVAILABLE');
      },
    });

    await expandAccountsSection(user);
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
    const user = userEvent.setup();
    renderBillingPage({
      onBillingAccountsList: () => {
        throw new ConnectError(RAW_PROVIDER_TEXT, Code.Internal);
      },
    });

    await expandAccountsSection(user);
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
    const user = userEvent.setup();
    renderBillingPage({
      onBillingAccountsList: () => {
        throw new ConnectError(`provider error ${EXTERNAL_ID}`, Code.Internal);
      },
    });

    await expandAccountsSection(user);
    await screen.findByRole('heading', { name: 'Could not load billing accounts' });
    expect(document.body.textContent).not.toContain(EXTERNAL_ID);
    expectNoBillingData();
  });

  it('never renders the external billing account id or billing data in the page', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    await expandAccountsTable(user);
    expectExternalIdOnlyIn(accountsTable());
    expectNoBillingData();
  });

  it('shows assignment tenant names with an ID fallback and only current rows can be reassigned', async () => {
    renderBillingPage();

    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    const rows = within(table).getAllByRole('row');
    expect(within(rows[1]).getByRole('cell', { name: 'Alpha tenant' })).toBeInTheDocument();
    expect(within(rows[2]).getByRole('cell', { name: 'Beta tenant' })).toBeInTheDocument();
    expect(within(rows[3]).getByRole('cell', { name: 'tenant-c' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('link', { name: 'Alpha tenant' })).toHaveAttribute(
      'href',
      '/admin/tenants/tenant-a',
    );
    expect(within(rows[2]).getByRole('link', { name: 'Beta tenant' })).toHaveAttribute(
      'href',
      '/admin/tenants/tenant-b',
    );
    expect(within(rows[3]).getByRole('link', { name: 'tenant-c' })).toHaveAttribute(
      'href',
      '/admin/tenants/tenant-c',
    );
    expect(within(rows[1]).getByRole('button', { name: 'Reassign' })).toBeInTheDocument();
    expect(within(rows[3]).queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
  });

  it('creates a CONNECTED assignment with deterministic metadata and the tenant ID', async () => {
    const user = userEvent.setup();
    let createdRequest:
      | Parameters<NonNullable<MockTransportOverrides['onTenantBillingAssignmentCreate']>>[0]
      | undefined;
    let currentAssignments = [...assignments];
    renderBillingPage({
      onTenantBillingAssignmentsList: () => ({ items: currentAssignments }),
      onTenantBillingAssignmentCreate: (request) => {
        createdRequest = request;
        const object = create(TenantBillingAssignmentSchema, {
          id: 'assignment-new',
          metadata: request.object?.metadata,
          spec: request.object?.spec,
          status: {
            connectionState: TenantBillingAssignmentConnectionState.CONNECTED,
            effectiveFromTimestamp: assignedFrom,
          },
        });
        currentAssignments = [object, ...currentAssignments];
        return { object };
      },
    });

    await openAssignDialog(user);
    await chooseNewAssignment(user);
    await user.click(screen.getByRole('button', { name: 'Assign' }));

    expect(await screen.findByText('Assignment saved: Billing connected')).toBeInTheDocument();
    expect(createdRequest?.object?.metadata?.tenant).toBe('tenant-new');
    expect(createdRequest?.object?.metadata?.name).toBe('billing-tenant-new');
    expect(createdRequest?.object?.spec?.billingAccount?.id).toBe('acct-active');
    expect(await screen.findByRole('cell', { name: 'New tenant' })).toBeInTheDocument();
  });

  it('creates a PENDING assignment and shows its remediation in the page body', async () => {
    const user = userEvent.setup();
    const pendingAccount = accountWithExternalBillingAccountId(accounts[0]);
    let currentAssignments = [...assignments];
    renderBillingPage({
      onBillingAccountsList: () => ({ items: [pendingAccount, ...accounts.slice(1)] }),
      onTenantBillingAssignmentsList: () => ({ items: currentAssignments }),
      onTenantBillingAssignmentCreate: (request) => {
        const object = create(TenantBillingAssignmentSchema, {
          id: 'assignment-created-pending',
          metadata: request.object?.metadata,
          spec: request.object?.spec,
          status: {
            connectionState: TenantBillingAssignmentConnectionState.PENDING,
            effectiveFromTimestamp: assignedFrom,
            message: `${PENDING_REASON}: ${RAW_PROVIDER_TEXT} ${EXTERNAL_ID}`,
          },
        });
        currentAssignments = [object, ...currentAssignments];
        return { object };
      },
    });

    await openAssignDialog(user);
    await chooseNewAssignment(user);
    await user.click(screen.getByRole('button', { name: 'Assign' }));

    expect(await screen.findByText('Assignment saved: Billing pending')).toBeInTheDocument();
    expect(await screen.findByText(`Reason code: ${PENDING_REASON}`)).toBeInTheDocument();
    expectExternalIdOnlyIn(accountsTable(), remediationPanel());
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
    expect(document.body.textContent).not.toMatch(/provider was updated|provider updated/i);
  });

  it('disables accounts and tenants that are inactive, unknown, or already linked', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    await openAssignDialog(user);
    await user.click(screen.getByRole('button', { name: 'Billing account' }));
    expect(await screen.findByRole('option', { name: 'Development account' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(
      await screen.findByRole('option', { name: /Production account.*Already linked/ }),
    ).toBeDisabled();
    expect(
      await screen.findByRole('option', { name: /Legacy account.*Billing account inactive/ }),
    ).toBeDisabled();
    expect(
      await screen.findByRole('option', { name: /Unclassified account.*state unknown/ }),
    ).toBeDisabled();

    await user.type(screen.getByRole('textbox', { name: 'Search tenants' }), 'Alpha');
    await user.click(screen.getByRole('button', { name: 'Tenant' }));
    expect(
      await screen.findByRole('option', { name: /Alpha tenant.*Already linked/ }),
    ).toBeDisabled();
  });

  it('explains an empty tenant search result', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    await openAssignDialog(user);
    await user.type(screen.getByRole('textbox', { name: 'Search tenants' }), 'no-such-tenant');

    expect(await screen.findByText('No tenants match your search')).toBeInTheDocument();
    expect(screen.getByText('Try another tenant name or ID.')).toBeInTheDocument();
  });

  it('matches tenants with a search that has surrounding whitespace', async () => {
    const user = userEvent.setup();
    renderBillingPage();

    await openAssignDialog(user);
    await user.type(screen.getByRole('textbox', { name: 'Search tenants' }), '  New  ');
    await user.click(screen.getByRole('button', { name: 'Tenant' }));

    expect(await screen.findByRole('option', { name: 'New tenant' })).toBeInTheDocument();
    expect(screen.queryByText('No tenants match your search')).not.toBeInTheDocument();
  });

  it('revalidates account state immediately before creating an assignment', async () => {
    const user = userEvent.setup();
    let accountLists = 0;
    let createCalls = 0;
    renderBillingPage({
      onBillingAccountsList: () => {
        accountLists += 1;
        return {
          items:
            accountLists === 1
              ? accounts
              : accounts.map((account) =>
                  account.id === 'acct-active'
                    ? create(BillingAccountSchema, {
                        id: account.id,
                        metadata: {
                          name: account.metadata?.name,
                          tenant: account.metadata?.tenant,
                          version: account.metadata?.version,
                        },
                        status: {
                          displayName: account.status?.displayName,
                          baseCurrency: account.status?.baseCurrency,
                          state: BillingAccountState.INACTIVE,
                          stateObservationTimestamp: account.status?.stateObservationTimestamp,
                          externalBillingAccountId: account.status?.externalBillingAccountId,
                        },
                      })
                    : account,
                ),
        };
      },
      onTenantBillingAssignmentCreate: () => {
        createCalls += 1;
        return { object: assignments[0] };
      },
    });

    await openAssignDialog(user);
    await chooseNewAssignment(user);
    await user.click(screen.getByRole('button', { name: 'Assign' }));

    expect(
      await screen.findByText(
        'This billing account is no longer active. The lists have been refreshed. Choose an active account.',
      ),
    ).toBeInTheDocument();
    expect(accountLists).toBeGreaterThan(1);
    expect(createCalls).toBe(0);
    expectExternalIdOnlyIn(accountsTable());
  });

  it('shows only the PENDING reason prefix and its remediation ID, then re-submits the same assignment', async () => {
    const user = userEvent.setup();
    const pending = pendingAssignment();
    const pendingAccount = accountWithExternalBillingAccountId(accounts[2]);
    let currentAssignments = [assignments[0], pending, assignments[2]];
    let updateRequest:
      | Parameters<NonNullable<MockTransportOverrides['onTenantBillingAssignmentUpdate']>>[0]
      | undefined;
    renderBillingPage({
      onBillingAccountsList: () => ({
        items: [accounts[0], accounts[1], pendingAccount, ...accounts.slice(3)],
      }),
      onTenantBillingAssignmentsList: () => ({ items: currentAssignments }),
      onTenantBillingAssignmentUpdate: (request) => {
        updateRequest = request;
        const connected = create(TenantBillingAssignmentSchema, {
          id: pending.id,
          metadata: pending.metadata,
          spec: pending.spec,
          status: {
            connectionState: TenantBillingAssignmentConnectionState.CONNECTED,
            effectiveFromTimestamp: pending.status?.effectiveFromTimestamp,
            message: '',
          },
        });
        currentAssignments = [assignments[0], connected, assignments[2]];
        return { object: connected };
      },
    });

    expect(await screen.findByText(`Reason code: ${PENDING_REASON}`)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Set the account's native external ID field in the billing provider to the value shown below, then re-submit the assignment to re-verify.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('External billing account ID')).toBeInTheDocument();
    expectExternalIdOnlyIn(accountsTable(), remediationPanel());
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
    expect(document.body.textContent).not.toMatch(/provider was updated|provider updated/i);

    await user.click(screen.getByRole('button', { name: 'Re-submit assignment' }));

    expect(updateRequest).toBeDefined();
    expect(
      await screen.findByText('Assignment re-submitted: Billing connected'),
    ).toBeInTheDocument();
    expect(updateRequest?.object?.id).toBe('assignment-2');
    expect(updateRequest?.object?.metadata?.name).toBe('tenant-b-billing');
    expect(updateRequest?.object?.metadata?.tenant).toBe('tenant-b');
    expect(updateRequest?.object?.spec?.billingAccount?.id).toBe('acct-pending');
    expect(updateRequest?.updateMask?.paths).toEqual(['spec.billing_account']);
    await waitFor(() => expectExternalIdOnlyIn(accountsTable()));
  });

  it('shows a safe conflict when re-submission detects a provider value mismatch', async () => {
    const user = userEvent.setup();
    const pending = pendingAssignment();
    const pendingAccount = accountWithExternalBillingAccountId(accounts[2]);
    renderBillingPage({
      onBillingAccountsList: () => ({
        items: [accounts[0], accounts[1], pendingAccount, ...accounts.slice(3)],
      }),
      onTenantBillingAssignmentsList: () => ({ items: [assignments[0], pending, assignments[2]] }),
      onTenantBillingAssignmentUpdate: () => {
        throw billingError(Code.FailedPrecondition, 'BILLING_CORRELATION_ID_CONFLICT');
      },
    });

    await screen.findByRole('region', { name: 'Billing assignment remediation' });
    await user.click(screen.getByRole('button', { name: 'Re-submit assignment' }));

    expect(
      await screen.findByText('Reason code: BILLING_CORRELATION_ID_CONFLICT'),
    ).toBeInTheDocument();
    const errorText = screen.getByText(CONFLICT_COPY);
    expect(errorText).toBeInTheDocument();
    expect(errorText.closest('[data-ouia-component-type="PF6/Alert"]')?.textContent).not.toContain(
      EXTERNAL_ID,
    );
    expectExternalIdOnlyIn(accountsTable(), remediationPanel());
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
  });

  it('shows External ID conflicts with fixed copy only and refreshes lists', async () => {
    const user = userEvent.setup();
    let assignmentLists = 0;
    let accountLists = 0;
    renderBillingPage({
      onBillingAccountsList: () => {
        accountLists += 1;
        return { items: accounts };
      },
      onTenantBillingAssignmentsList: () => {
        assignmentLists += 1;
        return { items: assignments };
      },
      onTenantBillingAssignmentCreate: () => {
        throw billingError(Code.FailedPrecondition, 'BILLING_CORRELATION_ID_CONFLICT');
      },
    });

    await openAssignDialog(user);
    await chooseNewAssignment(user);
    await user.click(screen.getByRole('button', { name: 'Assign' }));

    expect(
      await screen.findByText('Reason code: BILLING_CORRELATION_ID_CONFLICT'),
    ).toBeInTheDocument();
    expect(screen.getByText(CONFLICT_COPY)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
    expectExternalIdOnlyIn(accountsTable());
    expect(accountLists).toBeGreaterThan(1);
    expect(assignmentLists).toBeGreaterThan(1);
  });

  it.each(['ACCOUNT_AMBIGUOUS', 'AMBIGUOUS'])(
    'shows ambiguity copy, not the provider-mismatch copy, for %s',
    async (reason) => {
      const user = userEvent.setup();
      renderBillingPage({
        onTenantBillingAssignmentCreate: () => {
          throw billingError(Code.FailedPrecondition, reason);
        },
      });

      await openAssignDialog(user);
      await chooseNewAssignment(user);
      await user.click(screen.getByRole('button', { name: 'Assign' }));

      expect(await screen.findByText(`Reason code: ${reason}`)).toBeInTheDocument();
      expect(screen.getByText(AMBIGUOUS_COPY)).toBeInTheDocument();
      expect(screen.queryByText(CONFLICT_COPY)).not.toBeInTheDocument();
      expectExternalIdOnlyIn(accountsTable());
      expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
    },
  );

  it.each([
    {
      reason: 'ACCOUNT_ALREADY_BOUND',
      message:
        'This billing account is already linked to another tenant. The lists have been refreshed.',
    },
    {
      reason: 'TENANT_ALREADY_BOUND',
      message:
        'This tenant already has a billing account. The list has been refreshed; use Reassign from the current assignment.',
    },
  ])(
    'explains $reason safely after another admin changes an assignment',
    async ({ reason, message }) => {
      const user = userEvent.setup();
      const calls = renderBillingPage({
        onTenantBillingAssignmentCreate: () => {
          throw billingError(Code.FailedPrecondition, reason);
        },
      });

      await openAssignDialog(user);
      await chooseNewAssignment(user);
      await user.click(screen.getByRole('button', { name: 'Assign' }));

      expect(await screen.findByText(`Reason code: ${reason}`)).toBeInTheDocument();
      expect(
        screen.getByText(
          reason === 'ACCOUNT_ALREADY_BOUND'
            ? 'This billing account is already linked to another tenant. The lists have been refreshed; choose a different account.'
            : message,
        ),
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
      expectExternalIdOnlyIn(accountsTable());
      expect(calls.accounts).toBeGreaterThan(1);
      expect(calls.assignments).toBeGreaterThan(1);
    },
  );

  it('requires interval-close confirmation before reassigning and sends the supported Update request', async () => {
    const user = userEvent.setup();
    let updateRequest:
      | Parameters<NonNullable<MockTransportOverrides['onTenantBillingAssignmentUpdate']>>[0]
      | undefined;
    let updateCalls = 0;
    let currentAssignments = [...assignments];
    renderBillingPage({
      onTenantBillingAssignmentsList: () => ({ items: currentAssignments }),
      onTenantBillingAssignmentUpdate: (request) => {
        updateCalls += 1;
        updateRequest = request;
        const reassigned = create(TenantBillingAssignmentSchema, {
          id: 'assignment-new-interval',
          metadata: request.object?.metadata,
          spec: request.object?.spec,
          status: {
            connectionState: TenantBillingAssignmentConnectionState.CONNECTED,
            effectiveFromTimestamp: observed,
          },
        });
        currentAssignments = [reassigned, assignments[1], assignments[2]];
        return { object: reassigned };
      },
    });

    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    const currentRow = within(table).getAllByRole('row')[1];
    await user.click(within(currentRow).getByRole('button', { name: 'Reassign' }));
    await chooseOption(user, 'Billing account', 'Development account');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(
      screen.getByText('The current billing interval closes and a new interval starts now.'),
    ).toBeInTheDocument();
    expect(updateCalls).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Confirm reassign' }));

    expect(updateCalls).toBe(1);
    expect(await screen.findByText('Assignment reassigned: Billing connected')).toBeInTheDocument();
    expect(updateCalls).toBe(1);
    expect(updateRequest?.object?.id).toBe('assignment-1');
    expect(updateRequest?.object?.metadata?.name).toBe('tenant-a-billing');
    expect(updateRequest?.object?.metadata?.tenant).toBe('tenant-a');
    expect(updateRequest?.object?.spec?.billingAccount?.id).toBe('acct-active');
    expect(updateRequest?.updateMask?.paths).toEqual(['spec.billing_account']);
  });

  it('refreshes lists and reports an Aborted reassign without exposing the server message', async () => {
    const user = userEvent.setup();
    const calls = renderBillingPage({
      onTenantBillingAssignmentUpdate: () => {
        throw billingError(Code.Aborted);
      },
    });

    const table = await screen.findByRole('grid', { name: 'Linked OSAC tenants' });
    await user.click(
      within(within(table).getAllByRole('row')[1]).getByRole('button', { name: 'Reassign' }),
    );
    await chooseOption(user, 'Billing account', 'Development account');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Confirm reassign' }));

    expect(
      await screen.findByText(
        'The assignment changed while you were working. The lists have been refreshed; review the current assignment and try again.',
      ),
    ).toBeInTheDocument();
    expect(calls.accounts).toBeGreaterThan(1);
    expect(calls.assignments).toBeGreaterThan(1);
    expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
    expectExternalIdOnlyIn(accountsTable());
  });

  it.each([
    {
      error: new ConnectError(RAW_PROVIDER_TEXT, Code.Unavailable),
      message: 'The billing provider is unavailable. Try again later.',
    },
    {
      error: new ConnectError(RAW_PROVIDER_TEXT, Code.InvalidArgument),
      message: 'Review the tenant and billing account selection, then try again.',
    },
    {
      error: billingError(Code.PermissionDenied),
      message: 'You do not have permission to change billing assignments.',
    },
  ])(
    'uses fixed copy for provider, validation and permission errors',
    async ({ error, message }) => {
      const user = userEvent.setup();
      renderBillingPage({
        onTenantBillingAssignmentCreate: () => {
          throw error;
        },
      });

      await openAssignDialog(user);
      await chooseNewAssignment(user);
      await user.click(screen.getByRole('button', { name: 'Assign' }));

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(document.body.textContent).not.toContain(RAW_PROVIDER_TEXT);
      expectExternalIdOnlyIn(accountsTable());
    },
  );

  it('never sends BillingAccounts or TenantBillingAssignments Get/Delete RPCs', async () => {
    const calls = renderBillingPage();
    await screen.findByRole('grid', { name: 'Linked OSAC tenants' });

    const forbiddenCalls = calls.rpcSpy.mock.calls
      .map(([method]) => `${method.parent.typeName}.${method.name.toLowerCase()}`)
      .filter((method) =>
        [BillingAccounts.typeName, TenantBillingAssignments.typeName].some(
          (service) => method === `${service}.get` || method === `${service}.delete`,
        ),
      );
    expect(forbiddenCalls).toEqual([]);
  });
});
