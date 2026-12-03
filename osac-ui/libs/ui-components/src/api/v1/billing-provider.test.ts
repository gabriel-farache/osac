import { describe, expect, it } from 'vitest';

import { billingProviderDisplayName, safeProviderConsoleUrl } from './billing-provider';

describe('billingProviderDisplayName', () => {
  it('uses the provider display name for M360', () => {
    expect(billingProviderDisplayName('m360')).toBe('M360');
  });

  it('preserves unknown provider keys', () => {
    expect(billingProviderDisplayName('future-provider')).toBe('future-provider');
  });
});

describe('safeProviderConsoleUrl', () => {
  it('accepts an absolute HTTPS URL with a host', () => {
    expect(safeProviderConsoleUrl('https://billing.example.com/accounts')).toBe(
      'https://billing.example.com/accounts',
    );
  });

  it.each([
    undefined,
    '',
    'http://billing.example.com',
    'https://',
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'https://user:password@billing.example.com',
    '/relative/path',
    'billing console',
  ])('rejects unsafe or missing URLs: %s', (url) => {
    expect(safeProviderConsoleUrl(url)).toBeUndefined();
  });
});
