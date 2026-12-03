import { BillingProviderState } from '@osac/types/private';

import { toSafeExternalUrl } from '../../utils/safeExternalUrl';

export const billingProviderDisplayName = (providerKey: string): string =>
  providerKey === 'm360' ? 'M360' : providerKey;

export const safeProviderConsoleUrl = (url?: string): string | undefined =>
  toSafeExternalUrl(url, 'https:') ?? undefined;

export const isBillingProviderConfigured = (state: BillingProviderState | undefined): boolean =>
  state === BillingProviderState.AVAILABLE || state === BillingProviderState.UNAVAILABLE;
