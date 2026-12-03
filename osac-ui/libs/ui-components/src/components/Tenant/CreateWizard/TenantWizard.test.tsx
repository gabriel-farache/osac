import type { NavigateFunction, NavigateOptions } from 'react-router-dom';
import { Code, ConnectError } from '@connectrpc/connect';
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type BillingAccount,
  BillingAccountState,
  BillingProviderState,
  type Tenant,
  type TenantBillingAssignment,
  TenantBillingAssignmentConnectionState,
  type TenantBillingAssignmentsCreateRequest,
  type TenantBillingAssignmentsCreateResponse,
  type TenantsCreateRequest,
  type TenantsCreateResponse,
  type TenantsUpdateRequest,
  type TenantsUpdateResponse,
} from '@osac/types/private';

import TenantWizard, { type TenantWizardStartStep } from './TenantWizard';
import type { MockTransportOverrides } from '../../../test-utils/createMockConnectTransport';
import { renderWithProviders } from '../../../test-utils/TestProviders';

const mockNavigate = vi.fn<(to: string, options?: NavigateOptions) => void>();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate as unknown as NavigateFunction,
  };
});

const tenant = {
  id: 'tenant-1',
  metadata: { name: 'acme-corp' },
  spec: { domains: ['acme.example.com'], externalBillingId: 'A00078421' },
} as Tenant;

const tenantWithoutDomains = {
  id: 'shared',
  metadata: { name: 'shared' },
  spec: {},
} as Tenant;

const createdTenant = {
  id: 'tenant-new',
  metadata: { name: 'new-tenant' },
  spec: { domains: ['new.example.com'] },
} as Tenant;

const tenantCreateResponse = (): TenantsCreateResponse =>
  ({ object: createdTenant }) as unknown as TenantsCreateResponse;

const availableBillingStatus = {
  object: { state: BillingProviderState.AVAILABLE, providerKey: 'm360' },
};

const activeAccount = (id: string, displayName: string): BillingAccount =>
  ({ id, status: { displayName, state: BillingAccountState.ACTIVE } }) as BillingAccount;

const assignmentResponse = (
  connectionState: TenantBillingAssignmentConnectionState,
  message = '',
): TenantBillingAssignmentsCreateResponse =>
  ({
    object: {
      id: 'assignment-new',
      metadata: { name: 'billing-tenant-new', tenant: 'tenant-new' },
      spec: { billingAccount: { id: 'account-1' } },
      status: { connectionState, message },
    },
  }) as unknown as TenantBillingAssignmentsCreateResponse;

const currentTenantAssignment = {
  id: 'assignment-tenant-1',
  metadata: { name: 'billing-tenant-1', tenant: 'tenant-1' },
  spec: { billingAccount: { id: 'account-1' } },
  status: { connectionState: TenantBillingAssignmentConnectionState.CONNECTED },
} as unknown as TenantBillingAssignment;

const errorInfoDetail = (reason: string) => {
  const bytes = [...new TextEncoder().encode(reason)];
  return {
    type: 'google.rpc.ErrorInfo',
    value: new Uint8Array([(1 << 3) | 2, bytes.length, ...bytes]),
  };
};

const makeUpdateMock = (value: Tenant) =>
  vi.fn(
    (_req: TenantsUpdateRequest): TenantsUpdateResponse =>
      ({ object: value }) as unknown as TenantsUpdateResponse,
  );

const renderWizard = (
  overrides?: MockTransportOverrides,
  startStep?: TenantWizardStartStep,
  resource: Tenant = tenant,
) =>
  renderWithProviders(<TenantWizard tenant={resource} startStep={startStep} />, {
    transportOverrides: overrides,
  });

const renderCreateWizard = (overrides?: MockTransportOverrides) =>
  renderWithProviders(<TenantWizard />, { transportOverrides: overrides });

const goToCreateBillingStep = async (user: UserEvent) => {
  await user.type(screen.getByRole('textbox', { name: 'Tenant name' }), 'new-tenant');
  await user.type(screen.getByRole('textbox', { name: 'Primary email domain' }), 'new.example.com');
  await user.click(screen.getByRole('button', { name: 'Next' }));
};

const chooseAccount = async (user: UserEvent, displayName: string) => {
  const select = screen.getByRole('button', { name: 'Billing account' });
  await waitFor(() => expect(select).not.toHaveAttribute('aria-busy', 'true'));
  await user.click(select);
  await user.click(await screen.findByRole('option', { name: displayName }));
};

const changeBillingId = async (user: UserEvent, value: string) => {
  const input = screen.getByRole('textbox', { name: 'External billing ID' });
  await user.clear(input);
  if (value) {
    await user.type(input, value);
  }
};

describe('TenantWizard in edit mode', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
  });

  it('starts on the billing step when asked to', () => {
    renderWizard(undefined, 'billing');

    expect(screen.getByRole('textbox', { name: 'External billing ID' })).toHaveValue('A00078421');
  });

  it('keeps the tenant name read-only', async () => {
    const { user } = renderWizard(undefined, 'billing');

    await user.click(screen.getByRole('button', { name: 'General' }));

    expect(screen.getByRole('textbox', { name: 'Tenant name' })).toBeDisabled();
  });

  it('reviews the change before saving', async () => {
    const { user } = renderWizard(undefined, 'billing');

    await changeBillingId(user, 'B0001');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    expect(screen.getByText('Review your changes before saving.')).toBeInTheDocument();
    expect(screen.getByText('A00078421')).toBeInTheDocument();
    expect(screen.getByText('B0001')).toBeInTheDocument();
    expect(screen.queryByText('Primary email domain')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('saves the id with a mask limited to the changed field', async () => {
    const onUpdate = makeUpdateMock(tenant);
    const { user } = renderWizard({ onTenantUpdate: onUpdate }, 'billing');

    await changeBillingId(user, 'B0001');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalled();
    });
    const request: TenantsUpdateRequest = onUpdate.mock.calls[0][0];
    expect(request.object?.id).toBe('tenant-1');
    expect(request.object?.metadata).toBeUndefined();
    expect(request.object?.spec?.externalBillingId).toBe('B0001');
    expect(request.updateMask?.paths).toEqual(['spec.external_billing_id']);
  });

  it('clears the id by omitting it from the masked write', async () => {
    const onUpdate = makeUpdateMock(tenant);
    const { user } = renderWizard({ onTenantUpdate: onUpdate }, 'billing');

    await changeBillingId(user, '');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalled();
    });
    const request: TenantsUpdateRequest = onUpdate.mock.calls[0][0];
    expect(request.object?.spec?.externalBillingId).toBeUndefined();
    expect(request.updateMask?.paths).toEqual(['spec.external_billing_id']);
  });

  it('saves a tenant that has no email domain', async () => {
    const onUpdate = makeUpdateMock(tenantWithoutDomains);
    const { user } = renderWizard({ onTenantUpdate: onUpdate }, 'billing', tenantWithoutDomains);

    await user.type(screen.getByRole('textbox', { name: 'External billing ID' }), 'A0001');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalled();
    });
    const request: TenantsUpdateRequest = onUpdate.mock.calls[0][0];
    expect(request.object?.spec?.externalBillingId).toBe('A0001');
    expect(request.updateMask?.paths).toEqual(['spec.external_billing_id']);
    expect(mockNavigate).toHaveBeenCalledWith('/admin/tenants');
  });

  it('sends only the domains path when a domain changes', async () => {
    const onUpdate = makeUpdateMock(tenant);
    const { user } = renderWizard({ onTenantUpdate: onUpdate });

    const primaryDomain = screen.getByRole('textbox', { name: 'Primary email domain' });
    await user.clear(primaryDomain);
    await user.type(primaryDomain, 'acme-corp.example.com');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalled();
    });
    const request: TenantsUpdateRequest = onUpdate.mock.calls[0][0];
    expect(request.object?.spec?.domains).toEqual(['acme-corp.example.com']);
    expect(request.updateMask?.paths).toEqual(['spec.domains']);
  });

  it('disables saving when nothing changed', async () => {
    const onUpdate = vi.fn();
    const { user } = renderWizard({ onTenantUpdate: onUpdate }, 'billing');

    await user.click(screen.getByRole('button', { name: 'Next' }));

    expect(
      screen.getByText('No changes yet. Update a step to see a before-and-after summary here.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('shows the save error from the API', async () => {
    const { user } = renderWizard(
      {
        onTenantUpdate: () => {
          throw new ConnectError('billing id is already in use', Code.InvalidArgument);
        },
      },
      'billing',
    );

    await changeBillingId(user, 'B0001');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByText('Unable to save tenant')).toBeInTheDocument();
    });
    expect(screen.getByText('billing id is already in use')).toBeInTheDocument();
  });
});

describe('TenantWizard billing registration', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
  });

  it('keeps the optional free-text step when billing is not configured without listing billing resources', async () => {
    const onBillingAccountsList = vi.fn();
    const onTenantBillingAssignmentsList = vi.fn();
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => ({
        object: { state: BillingProviderState.NOT_CONFIGURED },
      }),
      onBillingAccountsList,
      onTenantBillingAssignmentsList,
    });

    await goToCreateBillingStep(user);

    expect(screen.getByRole('textbox', { name: 'External billing ID' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open M360/ })).not.toBeInTheDocument();
    expect(
      screen.queryByText('Optional. Not checked against the platform.'),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(onBillingAccountsList).not.toHaveBeenCalled());
    expect(onTenantBillingAssignmentsList).not.toHaveBeenCalled();
  });

  it('reviews and registers without billing when the configured provider choice is later', async () => {
    const onTenantCreate = vi.fn(
      (_request: TenantsCreateRequest): TenantsCreateResponse => tenantCreateResponse(),
    );
    const onTenantBillingAssignmentCreate = vi.fn();
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
      onTenantCreate,
      onTenantBillingAssignmentCreate,
    });

    await goToCreateBillingStep(user);
    await user.click(screen.getByRole('radio', { name: /Set up billing later/ }));

    expect(screen.getByText('Optional. Not checked against the platform.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Billing provider' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open M360/ })).not.toBeInTheDocument();
    await changeBillingId(user, 'A00078421');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    expect(screen.getByText('Set up billing later')).toBeInTheDocument();
    expect(screen.getByText('External billing ID')).toBeInTheDocument();
    expect(screen.getByText('A00078421')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantCreate).toHaveBeenCalledOnce());
    expect(onTenantCreate.mock.calls[0][0].object?.spec?.externalBillingId).toBe('A00078421');
    expect(onTenantBillingAssignmentCreate).not.toHaveBeenCalled();
  });

  it('shows the billing provider above the account list, preselected with its only option', async () => {
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => ({
        object: {
          ...availableBillingStatus.object,
          consoleUrl: 'https://billing.example.com/home',
        },
      }),
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
    });

    await goToCreateBillingStep(user);
    const provider = screen.getByRole('button', { name: 'Billing provider' });
    const account = screen.getByRole('button', { name: 'Billing account' });
    expect(provider).toHaveTextContent('M360');
    expect(
      provider.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByText('Link an existing M360 billing account to this tenant.'),
    ).toBeInTheDocument();
    const consoleLink = screen.getByRole('link', { name: 'Open M360 (opens in a new tab)' });
    expect(consoleLink).toHaveAttribute('href', 'https://billing.example.com/home');
    expect(consoleLink).toHaveAttribute('target', '_blank');
    expect(consoleLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(
      consoleLink.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(provider);
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'M360' })).toBeInTheDocument();
  });

  it.each([undefined, 'http://billing.example.com'])(
    'hides a missing or unsafe provider link (%s)',
    async (consoleUrl) => {
      const { user } = renderCreateWizard({
        onBillingProviderStatusGet: () => ({
          object: { ...availableBillingStatus.object, consoleUrl },
        }),
        onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
        onTenantBillingAssignmentsList: () => ({ items: [] }),
      });

      await goToCreateBillingStep(user);
      expect(screen.getByRole('button', { name: 'Billing provider' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Open M360/ })).not.toBeInTheDocument();
    },
  );

  it('does not send a typed free-text ID when an account is linked', async () => {
    const onTenantCreate = vi.fn(
      (_request: TenantsCreateRequest): TenantsCreateResponse => tenantCreateResponse(),
    );
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
      onTenantCreate,
      onTenantBillingAssignmentCreate: () =>
        assignmentResponse(TenantBillingAssignmentConnectionState.CONNECTED),
    });

    await goToCreateBillingStep(user);
    await user.click(screen.getByRole('radio', { name: /Set up billing later/ }));
    await changeBillingId(user, 'A00078421');
    await user.click(screen.getByRole('radio', { name: /Link a billing account now/ }));
    await chooseAccount(user, 'Sample account');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantCreate).toHaveBeenCalledOnce());
    expect(onTenantCreate.mock.calls[0][0].object?.spec?.externalBillingId).toBeUndefined();
  });

  it('creates the tenant first, then links the selected account and reviews only its display name', async () => {
    const callOrder: string[] = [];
    const onTenantCreate = vi.fn((_request: TenantsCreateRequest): TenantsCreateResponse => {
      callOrder.push('tenant');
      return tenantCreateResponse();
    });
    const onTenantBillingAssignmentCreate = vi.fn(
      (_request: TenantBillingAssignmentsCreateRequest) => {
        callOrder.push('assignment');
        return assignmentResponse(TenantBillingAssignmentConnectionState.CONNECTED);
      },
    );
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
      onTenantCreate,
      onTenantBillingAssignmentCreate,
    });

    await goToCreateBillingStep(user);
    await chooseAccount(user, 'Sample account');
    await user.click(screen.getByRole('button', { name: 'Next' }));

    expect(screen.getByText('M360')).toBeInTheDocument();
    expect(screen.getByText('Sample account')).toBeInTheDocument();
    expect(screen.queryByText('External billing ID')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantBillingAssignmentCreate).toHaveBeenCalledOnce());
    expect(callOrder).toEqual(['tenant', 'assignment']);
    const createRequest = onTenantCreate.mock.calls[0][0];
    expect(createRequest.object?.spec?.externalBillingId).toBeUndefined();
    const assignmentRequest = onTenantBillingAssignmentCreate.mock.calls[0][0];
    expect(assignmentRequest.object?.metadata?.tenant).toBe('tenant-new');
    expect(assignmentRequest.object?.metadata?.name).toBe('billing-tenant-new');
    expect(assignmentRequest.object?.spec?.billingAccount?.id).toBe('account-1');
    expect(mockNavigate).toHaveBeenCalledWith('/admin/tenants/tenant-new');
  });

  it('revalidates the selected account after tenant creation and keeps the tenant if it became inactive', async () => {
    const onTenantCreate = vi.fn(
      (_request: TenantsCreateRequest): TenantsCreateResponse => tenantCreateResponse(),
    );
    let listCalls = 0;
    const onBillingAccountsList = vi.fn(() => {
      listCalls += 1;
      return {
        items: [
          listCalls === 1
            ? activeAccount('account-1', 'Sample account')
            : ({
                id: 'account-1',
                status: { displayName: 'Sample account', state: BillingAccountState.INACTIVE },
              } as BillingAccount),
        ],
      };
    });
    const onTenantBillingAssignmentCreate = vi.fn();
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList,
      onTenantBillingAssignmentsList: () => ({ items: [] }),
      onTenantCreate,
      onTenantBillingAssignmentCreate,
    });

    await goToCreateBillingStep(user);
    await chooseAccount(user, 'Sample account');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantCreate).toHaveBeenCalledOnce());
    expect(onBillingAccountsList).toHaveBeenCalledTimes(2);
    expect(onTenantBillingAssignmentCreate).not.toHaveBeenCalled();
    const [, navigation] = mockNavigate.mock.calls.at(-1) ?? [];
    expect(JSON.stringify(navigation)).toContain('ACCOUNT_INACTIVE');
  });

  it('keeps the tenant and navigates with a safe warning when assignment creation is pending', async () => {
    const onTenantCreate = vi.fn(
      (_request: TenantsCreateRequest): TenantsCreateResponse => tenantCreateResponse(),
    );
    const onTenantBillingAssignmentCreate = vi.fn(() =>
      assignmentResponse(
        TenantBillingAssignmentConnectionState.PENDING,
        'BILLING_PROVIDER_CORRELATION_WRITE_UNSUPPORTED: private external id',
      ),
    );
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
      onTenantCreate,
      onTenantBillingAssignmentCreate,
    });

    await goToCreateBillingStep(user);
    await chooseAccount(user, 'Sample account');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantBillingAssignmentCreate).toHaveBeenCalledOnce());
    expect(onTenantCreate).toHaveBeenCalledOnce();
    const [path, navigation] = mockNavigate.mock.calls.at(-1) ?? [];
    expect(path).toBe('/admin/tenants/tenant-new');
    expect(JSON.stringify(navigation)).toContain('BILLING_PROVIDER_CORRELATION_WRITE_UNSUPPORTED');
    expect(JSON.stringify(navigation)).not.toContain('private external id');
  });

  it('keeps the tenant and strips provider bodies and external IDs from assignment failures', async () => {
    const externalId = 'external-id-never-render-this';
    const rawProviderBody = `provider returned ${externalId}`;
    const assignmentError = new ConnectError(rawProviderBody, Code.AlreadyExists);
    assignmentError.details = [
      errorInfoDetail('BILLING_CORRELATION_ID_CONFLICT'),
    ] as typeof assignmentError.details;
    const onTenantCreate = vi.fn(
      (_request: TenantsCreateRequest): TenantsCreateResponse => tenantCreateResponse(),
    );
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
      onTenantCreate,
      onTenantBillingAssignmentCreate: () => {
        throw assignmentError;
      },
    });

    await goToCreateBillingStep(user);
    await chooseAccount(user, 'Sample account');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantCreate).toHaveBeenCalledOnce());
    const [, navigation] = mockNavigate.mock.calls.at(-1) ?? [];
    expect(JSON.stringify(navigation)).toContain('BILLING_CORRELATION_ID_CONFLICT');
    expect(JSON.stringify(navigation)).not.toContain(rawProviderBody);
    expect(JSON.stringify(navigation)).not.toContain(externalId);
    expect(screen.queryByText(rawProviderBody)).not.toBeInTheDocument();
    expect(screen.queryByText(externalId)).not.toBeInTheDocument();
  });

  it('shows an account retrieval loading state only after entering the link-now step', async () => {
    const onBillingAccountsList = vi.fn(() => new Promise<never>(() => {}));
    const onTenantBillingAssignmentsList = vi.fn(() => new Promise<never>(() => {}));
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList,
      onTenantBillingAssignmentsList,
    });

    expect(onBillingAccountsList).not.toHaveBeenCalled();
    await goToCreateBillingStep(user);

    expect(await screen.findByText('Retrieving M360 billing accounts…')).toBeInTheDocument();
    expect(onBillingAccountsList).toHaveBeenCalledOnce();
    expect(onTenantBillingAssignmentsList).toHaveBeenCalledOnce();
  });

  it('shows a status loading state before it can determine the billing setup', async () => {
    const onBillingAccountsList = vi.fn();
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => new Promise<never>(() => {}),
      onBillingAccountsList,
    });

    await goToCreateBillingStep(user);

    expect(screen.getByText('Checking billing setup…')).toBeInTheDocument();
    expect(onBillingAccountsList).not.toHaveBeenCalled();
  });

  it('shows a fixed account-load error with retry and an empty-account explanation', async () => {
    const onBillingAccountsList = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new ConnectError('private account response', Code.Unavailable);
      })
      .mockReturnValue({ items: [] });
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList,
      onTenantBillingAssignmentsList: () => ({ items: [] }),
    });

    await goToCreateBillingStep(user);
    expect(
      await screen.findByText(
        'Could not load billing accounts. Try again, or choose Set up billing later.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open M360/ })).not.toBeInTheDocument();
    expect(screen.queryByText('private account response')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByText(
        'No billing accounts are available. Create an account in the billing provider or choose Set up billing later.',
      ),
    ).toBeInTheDocument();
    expect(onBillingAccountsList).toHaveBeenCalledTimes(2);
  });

  it('labels inactive and linked accounts and keeps both unavailable options disabled', async () => {
    const inactive = {
      id: 'account-inactive',
      status: { displayName: 'Inactive account', state: BillingAccountState.INACTIVE },
    } as BillingAccount;
    const linked = activeAccount('account-linked', 'Linked account');
    const available = activeAccount('account-available', 'Available account');
    const linkedAssignment = {
      id: 'assignment-existing',
      metadata: { tenant: 'tenant-existing' },
      spec: { billingAccount: { id: 'account-linked' } },
      status: {},
    } as TenantBillingAssignment;
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [inactive, linked, available] }),
      onTenantBillingAssignmentsList: () => ({ items: [linkedAssignment] }),
    });

    await goToCreateBillingStep(user);
    const select = screen.getByRole('button', { name: 'Billing account' });
    await waitFor(() => expect(select).not.toHaveAttribute('aria-busy', 'true'));
    await user.click(select);

    const inactiveOption = await screen.findByRole('option', {
      name: /Inactive account.*Billing account inactive/,
    });
    const linkedOption = screen.getByRole('option', { name: /Linked account.*Already linked/ });
    expect(inactiveOption).toBeDisabled();
    expect(linkedOption).toBeDisabled();
    expect(screen.getByRole('option', { name: 'Available account' })).not.toBeDisabled();
  });

  it('requires an account for link-now', async () => {
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => availableBillingStatus,
      onBillingAccountsList: () => ({ items: [activeAccount('account-1', 'Sample account')] }),
      onTenantBillingAssignmentsList: () => ({ items: [] }),
    });

    await goToCreateBillingStep(user);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('button', { name: 'Billing account' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  it('offers only Set up billing later when the provider is unavailable', async () => {
    const unavailableAccounts = vi.fn();
    const unavailableAssignments = vi.fn();
    const unavailable = renderCreateWizard({
      onBillingProviderStatusGet: () => ({
        object: { state: BillingProviderState.UNAVAILABLE, providerKey: 'm360' },
      }),
      onBillingAccountsList: unavailableAccounts,
      onTenantBillingAssignmentsList: unavailableAssignments,
    });
    await goToCreateBillingStep(unavailable.user);

    expect(
      screen.getByText(
        'The billing provider is unavailable. You can register without billing and set it up later.',
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'External billing ID' })).toBeInTheDocument();
    expect(screen.getByText('Optional. Not checked against the platform.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Billing provider' })).not.toBeInTheDocument();
    expect(unavailableAccounts).not.toHaveBeenCalled();
    expect(unavailableAssignments).not.toHaveBeenCalled();
  });

  it('allows registration without billing when provider status cannot be checked', async () => {
    const onTenantCreate = vi.fn(
      (_request: TenantsCreateRequest): TenantsCreateResponse => tenantCreateResponse(),
    );
    const onBillingAccountsList = vi.fn();
    const onTenantBillingAssignmentsList = vi.fn();
    const { user } = renderCreateWizard({
      onBillingProviderStatusGet: () => {
        throw new ConnectError('private status error', Code.PermissionDenied);
      },
      onBillingAccountsList,
      onTenantBillingAssignmentsList,
      onTenantCreate,
    });

    await goToCreateBillingStep(user);
    expect(
      screen.getByText(
        'You do not have permission to check billing setup. You can register without billing and set it up later.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('private status error')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open M360/ })).not.toBeInTheDocument();
    await changeBillingId(user, 'A00078421');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Set up billing later')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Register tenant' }));

    await waitFor(() => expect(onTenantCreate).toHaveBeenCalledOnce());
    expect(onTenantCreate.mock.calls[0][0].object?.spec?.externalBillingId).toBe('A00078421');
    expect(onBillingAccountsList).not.toHaveBeenCalled();
    expect(onTenantBillingAssignmentsList).not.toHaveBeenCalled();
  });
});

describe('TenantWizard billing on edit', () => {
  beforeEach(() => {
    mockNavigate.mockReset();
  });

  it('keeps the free-text billing ID for a tenant without a current assignment when billing is configured', async () => {
    const onAssignmentsList = vi.fn(() => ({ items: [] }));
    const onUpdate = makeUpdateMock(tenant);
    const { user } = renderWizard(
      {
        onBillingProviderStatusGet: () => availableBillingStatus,
        onBillingAccountsList: () => ({ items: [] }),
        onTenantBillingAssignmentsList: onAssignmentsList,
        onTenantUpdate: onUpdate,
      },
      'billing',
    );

    await waitFor(() => expect(onAssignmentsList).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'External billing ID' })).toHaveValue('A00078421'),
    );
    expect(screen.queryByText(/provided by the billing provider/)).not.toBeInTheDocument();
    await changeBillingId(user, 'B0001');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
    const request: TenantsUpdateRequest = onUpdate.mock.calls[0][0];
    expect(request.object?.spec?.externalBillingId).toBe('B0001');
    expect(request.updateMask?.paths).toEqual(['spec.external_billing_id']);
  });

  it('shows the provider-managed note when the assignment check fails', async () => {
    const onUpdate = makeUpdateMock(tenant);
    renderWizard(
      {
        onBillingProviderStatusGet: () => availableBillingStatus,
        onTenantBillingAssignmentsList: () => {
          throw new ConnectError('private assignment response', Code.Unavailable);
        },
        onTenantUpdate: onUpdate,
      },
      'billing',
    );

    expect(
      await screen.findByText(
        'The External billing ID is provided by the billing provider. Manage the billing account from the tenant details.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'External billing ID' })).not.toBeInTheDocument();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('replaces the free-text billing ID with the provider-managed note and saves only domains', async () => {
    const onBillingAccountsList = vi.fn();
    const onUpdate = makeUpdateMock(tenant);
    const { user } = renderWizard(
      {
        onBillingProviderStatusGet: () => availableBillingStatus,
        onBillingAccountsList,
        onTenantBillingAssignmentsList: () => ({ items: [currentTenantAssignment] }),
        onTenantUpdate: onUpdate,
      },
      'billing',
    );

    expect(
      await screen.findByText(
        'The External billing ID is provided by the billing provider. Manage the billing account from the tenant details.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'External billing ID' })).not.toBeInTheDocument();
    expect(onBillingAccountsList).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    const primaryDomain = screen.getByRole('textbox', { name: 'Primary email domain' });
    await user.clear(primaryDomain);
    await user.type(primaryDomain, 'acme-corp.example.com');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledOnce());
    const request: TenantsUpdateRequest = onUpdate.mock.calls[0][0];
    expect(request.object?.spec?.domains).toEqual(['acme-corp.example.com']);
    expect(request.object?.spec?.externalBillingId).toBeUndefined();
    expect(request.updateMask?.paths).toEqual(['spec.domains']);
  });
});
