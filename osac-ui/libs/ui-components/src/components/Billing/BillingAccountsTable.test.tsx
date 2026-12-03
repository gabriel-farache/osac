import { create } from '@bufbuild/protobuf';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BillingAccountSchema, BillingAccountState } from '@osac/types/private';

import BillingAccountsTable from './BillingAccountsTable';
import { renderWithProviders } from '../../test-utils/TestProviders';

describe('BillingAccountsTable', () => {
  it('shows the account number of each account', () => {
    const accounts = [
      create(BillingAccountSchema, {
        id: 'account-with-number',
        status: {
          displayName: 'Named account',
          state: BillingAccountState.ACTIVE,
          accountNumber: 'ACC-123',
        },
      }),
      create(BillingAccountSchema, {
        id: 'account-without-number',
        status: {
          displayName: 'Another account',
          state: BillingAccountState.ACTIVE,
          accountNumber: 'ACC-456',
        },
      }),
    ];
    renderWithProviders(<BillingAccountsTable accounts={accounts} />);

    const table = screen.getByRole('grid', { name: 'Billing accounts' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['Billing account', 'External ID', 'Account number', 'Status', 'Base currency']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]).getAllByRole('cell')[2]).toHaveTextContent('ACC-123');
    expect(within(rows[1]).getAllByRole('cell')[2]).toHaveTextContent('ACC-456');
  });
});
