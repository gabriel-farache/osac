import { create } from '@bufbuild/protobuf';
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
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
) =>
  create(TenantBillingAssignmentSchema, {
    id,
    metadata: { name: `${id}-billing`, tenant },
    spec: { billingAccount: { id: 'acct-1' } },
    status: { connectionState },
  });

const renderTable = (
  assignments: ReturnType<typeof assignment>[],
  tenantNames = new Map<string, string>(),
) =>
  renderWithProviders(
    <BillingAssignmentsTable
      assignments={assignments}
      accountNames={new Map([['acct-1', 'Production account']])}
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
