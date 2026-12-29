import {
  isLoopbackFoundryEndpoint,
  type ConnectionKeyStatusReply,
  type ProviderSettings,
} from '../desktop/contracts';

export function activeModelConnection(settings: ProviderSettings, managedEndpoint = '') {
  const provider = settings.modelProvider
    ?? (isLoopbackFoundryEndpoint(settings.responsesEndpoint) ? 'local' : 'azure');
  const endpoint = provider === 'azure' ? settings.responsesEndpoint
    : settings.localManaged ? managedEndpoint
      : settings.localEndpoint ?? (settings.modelProvider ? '' : settings.responsesEndpoint);
  const deployment = provider === 'azure' ? settings.responsesDeployment
    : settings.localDeployment ?? (settings.modelProvider ? '' : settings.responsesDeployment);
  const loopback = isLoopbackFoundryEndpoint(endpoint);
  return { provider, endpoint: loopback === (provider === 'local') ? endpoint : '', deployment };
}

export function isFoundryReady(
  settings: ProviderSettings,
  status: ConnectionKeyStatusReply & { endpoint: string },
  managedEndpoint?: string,
) {
  const { provider, endpoint, deployment } = activeModelConnection(settings, managedEndpoint);
  return Boolean(
    endpoint.trim() && deployment.trim()
    && (provider === 'local' || (status.endpoint === endpoint && status.configured)),
  );
}
