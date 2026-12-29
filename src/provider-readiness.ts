import {
  isLoopbackFoundryEndpoint,
  type ConnectionKeyStatusReply,
  type ProviderSettings,
} from '../desktop/contracts';

export function isFoundryReady(
  settings: ProviderSettings,
  status: ConnectionKeyStatusReply & { endpoint: string },
) {
  return Boolean(
    settings.responsesEndpoint.trim()
    && settings.responsesDeployment.trim()
    && status.endpoint === settings.responsesEndpoint
    && (isLoopbackFoundryEndpoint(settings.responsesEndpoint) || status.configured),
  );
}
