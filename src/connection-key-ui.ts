import type { ConnectionKeyStatusReply } from '../desktop/contracts';

export const SAVED_KEY_MASK = '••••••••••••';

export function keyFieldPresentation(
  endpoint: string,
  status: ConnectionKeyStatusReply & { endpoint: string },
  draftKey: string,
) {
  const configured = status.endpoint === endpoint && status.configured;
  const hasDraft = Boolean(draftKey.trim());
  const statusError = status.endpoint === endpoint ? status.error : undefined;
  return {
    configured,
    hasDraft,
    placeholder: configured && !hasDraft ? SAVED_KEY_MASK : undefined,
    statusText: configured
      ? 'Saved for this endpoint'
      : statusError
        ? 'Saved-key status unavailable'
        : 'Key not saved',
    testDraft: hasDraft ? draftKey : undefined,
    canSave: hasDraft,
  };
}
