import { create } from '@bufbuild/protobuf';
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  type BillingAccount,
  BillingAccountSchema,
  TenantBillingAssignmentConnectionState,
  TenantBillingAssignmentSchema,
} from '@osac/types/private';

import BillingAssignmentsTable from './BillingAssignmentsTable';
import { renderWithProviders } from '../../test-utils/TestProviders';
import { tenantDetailsPath } from '../Tenant/routes';

const assignment = (
  id: string,
  tenant: string | undefined,
  connectionState: TenantBillingAssignmentConnectionState,
  accountId = 'acct-1',
) =>
  create(TenantBillingAssignmentSchema, {
    id,
    metadata: { name: `${id}-billing`, tenant },
    spec: { billingAccount: { id: accountId } },
    status: { connectionState },
  });

const accountWithNumber = create(BillingAccountSchema, {
  id: 'acct-1',
  status: { displayName: 'Production account', accountNumber: 'ACC-123' },
});

const renderTable = (
  assignments: ReturnType<typeof assignment>[],
  tenantNames = new Map<string, string>(),
  accountsById: ReadonlyMap<string, BillingAccount> = new Map([['acct-1', accountWithNumber]]),
) =>
  renderWithProviders(
    <BillingAssignmentsTable
      assignments={assignments}
      accountsById={accountsById}
      tenantNames={tenantNames}
      onReassign={vi.fn()}
    />,
  );

describe('BillingAssignmentsTable', () => {
  it('links the tenant name to its tenant details page', () => {
    renderTable(
      [assignment('a1', 'tenant-a', TenantBillingAssignmentConnectionState.CONNECTED)],
      new Map([['tenant-a', 'Alpha tenant']]),
    );

    expect(screen.getByRole('link', { name: 'Alpha tenant' })).toHaveAttribute(
      'href',
      tenantDetailsPath('tenant-a'),
    );
  });

  it('falls back to the tenant ID as the link text and encodes it in the href', () => {
    renderTable([assignment('a1', 'tenant a/1', TenantBillingAssignmentConnectionState.PENDING)]);

    const link = screen.getByRole('link', { name: 'tenant a/1' });
    expect(link).toHaveAttribute('href', '/admin/tenants/tenant%20a%2F1');
    expect(link).toHaveAttribute('href', tenantDetailsPath('tenant a/1'));
  });

  it('renders a dash and no tenant link when the assignment has no tenant', () => {
    renderTable([assignment('a1', undefined, TenantBillingAssignmentConnectionState.PENDING)]);

    const table = screen.getByRole('grid', { name: 'Linked OSAC tenants' });
    const [tenantCell] = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
    expect(tenantCell).toHaveTextContent('—');
    expect(within(table).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows the provider account number and a dash when it is unavailable', () => {
    renderTable(
      [
        assignment('a1', 'tenant-a', TenantBillingAssignmentConnectionState.CONNECTED),
        assignment(
          'a2',
          'tenant-b',
          TenantBillingAssignmentConnectionState.CONNECTED,
          'acct-without-number',
        ),
      ],
      new Map(),
      new Map([['acct-1', accountWithNumber]]),
    );

    const table = screen.getByRole('grid', { name: 'Linked OSAC tenants' });
    expect(within(table).getByRole('columnheader', { name: 'Account number' })).toBeInTheDocument();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]).getAllByRole('cell')[1]).toHaveTextContent('Production account');
    expect(within(rows[0]).getAllByRole('cell')[2]).toHaveTextContent('ACC-123');
    expect(within(rows[1]).getAllByRole('cell')[2]).toHaveTextContent('—');
  });

  it('shows dashes for the account name and number when the account is not listed', () => {
    renderTable(
      [assignment('a1', 'tenant-a', TenantBillingAssignmentConnectionState.CONNECTED, 'acct-gone')],
      new Map(),
      new Map(),
    );

    const table = screen.getByRole('grid', { name: 'Linked OSAC tenants' });
    const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell');
    expect(cells[1]).toHaveTextContent('—');
    expect(cells[2]).toHaveTextContent('—');
  });

  it.each([
    [TenantBillingAssignmentConnectionState.CONNECTED, 'Billing connected', 'pf-m-green'],
    [TenantBillingAssignmentConnectionState.PENDING, 'Billing pending', 'pf-m-blue'],
    [TenantBillingAssignmentConnectionState.FAILED, 'Billing account not linked', 'pf-m-red'],
  ])('shows %s as the text label %s with color %s', (state, text, colorClass) => {
    renderTable([assignment('a1', 'tenant-a', state)]);

    const table = screen.getByRole('grid', { name: 'Linked OSAC tenants' });
    const cell = within(table).getByRole('cell', { name: text });
    expect(cell.querySelector('.pf-v6-c-label')).toHaveClass(colorClass);
  });
});
