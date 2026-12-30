import {
  isCustomEndpoint,
  isLoopbackFoundryEndpoint,
  type ConnectionKeyStatusReply,
  type ProviderSettings,
} from '../desktop/contracts';
import type { EndpointConsent } from './preferences';

export function activeModelConnection(settings: ProviderSettings, managedEndpoint = '') {
  const provider = settings.modelProvider === 'custom' && !isCustomEndpoint(settings.customEndpoint ?? '')
    ? 'azure'
    : settings.modelProvider
    ?? (isLoopbackFoundryEndpoint(settings.responsesEndpoint) ? 'local' : 'azure');
  if (provider === 'custom') return {
    provider, endpoint: isCustomEndpoint(settings.customEndpoint ?? '') ? settings.customEndpoint! : '',
    deployment: settings.customDeployment ?? '',
  };
  const endpoint = provider === 'azure' ? settings.responsesEndpoint
    : settings.localManaged ? managedEndpoint
      : settings.localEndpoint ?? (settings.modelProvider ? '' : settings.responsesEndpoint);
  const deployment = provider === 'azure' ? settings.responsesDeployment
    : settings.localDeployment ?? (settings.modelProvider ? '' : settings.responsesDeployment);
  const loopback = isLoopbackFoundryEndpoint(endpoint);
  return { provider, endpoint: loopback === (provider === 'local') ? endpoint : '', deployment };
}

export function customConnectionIssue(settings: ProviderSettings, consent: EndpointConsent, practice = false) {
  for (const role of ['inference', 'decision'] as const) {
    const decision = role === 'decision';
    if (decision ? !practice || !settings.decisionCoverageEnabled || settings.decisionProvider !== 'custom'
      : settings.modelProvider !== 'custom') continue;
    const endpoint = decision ? settings.customDecisionEndpoint : settings.customEndpoint;
    const model = decision ? settings.customDecisionDeployment : settings.customDeployment;
    const label = decision ? 'Decision' : 'Inference';
    if (!endpoint || !isCustomEndpoint(endpoint) || !model?.trim())
      return `Enter a valid base URL and model for ${label} in Settings.`;
    if (consent[role] !== endpoint && !settings[decision ? 'customDecisionDisplayName' : 'customDisplayName'])
      return `Select Add provider for ${label} in Settings to send interview data to ${new URL(endpoint).host}.`;
  }
  return '';
}

export function isFoundryReady(
  settings: ProviderSettings,
  status: ConnectionKeyStatusReply & { endpoint: string },
  managedEndpoint?: string,
) {
  const { provider, endpoint, deployment } = activeModelConnection(settings, managedEndpoint);
  return Boolean(
    endpoint.trim() && deployment.trim()
    && (provider !== 'azure' || (status.endpoint === endpoint && status.configured)),
  );
}
