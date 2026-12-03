export const toSafeExternalUrl = (
  raw?: string,
  requiredProtocol?: 'http:' | 'https:',
): string | null => {
  if (!raw) {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    if (
      requiredProtocol
        ? parsed.protocol !== requiredProtocol
        : parsed.protocol !== 'http:' && parsed.protocol !== 'https:'
    ) {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
};
