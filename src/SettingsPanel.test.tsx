// @vitest-environment happy-dom

import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import packageJson from '../package.json';
import {
  FoundryLocalChatPicker,
  localChatCapabilityLabel,
  localChatModelsForToolMode,
  SettingsPanel,
} from './SettingsPanel';
import { DEFAULT_SETTINGS } from './attempts';
import { DEFAULT_PROVIDER_SETTINGS } from './preferences';

describe('SettingsPanel', () => {
  const noOp = () => {};
  const props = (): ComponentProps<typeof SettingsPanel> => ({
      closeRef: { current: null },
      onClose: noOp,
      settings: DEFAULT_SETTINGS,
      voices: [],
      desktopApp: false,
      speechStatus: null,
      speechCaptureStatus: null,
      localModelStatus: null,
      localModelTestMessage: '',
      localModelTestRunning: false,
      localModelTestTranscript: '',
      localModelTestInterimTranscript: '',
      microphoneDevices: [],
      microphoneDeviceId: '',
      microphoneDeviceMissing: false,
      onMicrophoneDeviceChange: noOp,
      providerSettings: DEFAULT_PROVIDER_SETTINGS,
      endpointConsent: {},
      onEndpointConsentChange: noOp,
      connectionTests: {
        responses: { pending: false, message: '', ok: null },
        decision: { pending: false, message: '', ok: null },
        speech: { pending: false, message: '', ok: null },
      },
      speechPreviewMessage: {},
      onSettingsChange: noOp,
      onProviderSettingsChange: noOp,
      onUseLocalChatModel: noOp,
      onUseLocalDecisionModel: noOp,
      localConnectionReady: false,
      localRestoreError: '',
      onPreview: noOp,
      onDownloadModel: noOp,
      onCancelModelDownload: noOp,
      onRetryModel: noOp,
      onTestLocalModel: noOp,
      onTestResponses: noOp,
      onTestDecision: noOp,
      onTestSpeech: noOp,
      connectionKeyStatuses: {
        foundry: { configured: false, endpoint: '' },
        decision: { configured: false, endpoint: '' },
        'custom-inference': { configured: false, endpoint: '' },
        'custom-decision': { configured: false, endpoint: '' },
        speech: { configured: false, endpoint: '' },
      },
      onSaveConnectionKey: async () => ({ ok: true }),
      onRemoveConnectionKey: async () => ({ ok: true }),
      micTestStatus: '',
      micTestRunning: false,
      onMicTest: noOp,
      attempts: [],
      attemptsLoading: false,
      attemptsError: '',
      onRefresh: noOp,
      onResume: noOp,
      onStartFresh: noOp,
      onPracticeMode: noOp,
      onDelete: noOp,
  });

  it('shows the package version without desktop IPC', () => {
    delete window.interviewCoach;

    expect(renderToStaticMarkup(<SettingsPanel {...props()} />))
      .toContain(`Version ${packageJson.version}`);
  });

  it('shows a discoverable log location and folder action in the desktop app', () => {
    const markup = renderToStaticMarkup(<SettingsPanel {...props()} desktopApp />);

    expect(markup).toContain('Debug logs');
    expect(markup).toContain('Open logs folder');
    expect(markup).toContain('%APPDATA%\\Interview Coach\\logs');
    expect(markup).toContain('foundry-setup-errors.jsonl');
  });

  it('shows only the selected model provider and keeps the separate Azure connections', () => {
    const base = props();
    const settings = {
      ...base.providerSettings,
      responsesEndpoint: 'https://resource.example.com/',
      responsesDeployment: 'azure-model',
      localEndpoint: 'http://localhost:5272/v1',
      localDeployment: 'local-model',
    };
    const provider = (modelProvider: 'azure' | 'local') => {
      const markup = renderToStaticMarkup(<SettingsPanel {...base} desktopApp
        providerSettings={{ ...settings, modelProvider }} />);
      expect(markup).toContain('Decision-1');
      const start = markup.indexOf('<section class="settings-section" aria-labelledby="model-provider-title"');
      expect(start).toBeGreaterThan(-1);
      return markup.slice(start, markup.indexOf('</section>', start));
    };
    expect(provider('azure')).toContain('type="password"');
    expect(provider('azure')).toContain('azure-model');
    expect(provider('azure')).not.toContain('local-model');
    expect(provider('local')).toContain('Choose model');
    expect(provider('local')).toContain('local-model');
    expect(provider('local')).not.toContain('type="password"');
    expect(provider('local')).not.toContain('azure-model');
  });

  it('filters local models by explicit tool capability without treating unknown as supported', () => {
    const models = [true, false, null].map((supportsToolCalling, index) => ({
      alias: 'same-model', id: `variant:${index}`, displayName: 'Same model',
      cached: false, device: 'CPU' as const, defaultVariant: index === 0, runtimeSetupRequired: false, supportsToolCalling,
    }));

    expect(localChatModelsForToolMode(models, true).map(({ id }) => id)).toEqual(['variant:0']);
    expect(localChatModelsForToolMode(models, false)).toHaveLength(3);
    expect(localChatCapabilityLabel(null)).toBe('Tool support unknown');
    expect(localChatCapabilityLabel(false)).toBe('Plain chat');
  });

  it('shows size before download and estimates speed from observed progress', async () => {
    vi.useFakeTimers();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const target = document.createElement('div');
    const root = createRoot(target);
    const model = { alias: 'model', id: 'model:1', displayName: 'Model', device: 'CPU' as const,
      cached: false, defaultVariant: true, runtimeSetupRequired: false, supportsToolCalling: false, downloadMb: 2000 };
    const render = (progress: number | null) => act(async () => root.render(<FoundryLocalChatPicker
      status={{ models: [model], selectedModel: null, serviceRunning: false, endpoint: '',
        download: progress == null ? null : { modelId: model.id, state: 'downloading', progress, message: 'Downloading' } }}
      selectedModel={model.id} toolsOnly={false} busy={false} message=""
      onSelect={noOp} onToolsOnlyChange={noOp} onRefresh={noOp} onUse={noOp} onDownload={noOp}
      onCancelDownload={noOp} onRetryDownload={noOp} />));
    try {
      await render(null);
      expect(target.textContent).toContain('Download model · 2 GB');
      await render(20);
      expect(target.textContent).toContain('Measuring speed');
      await render(22);
      await act(async () => { vi.advanceTimersByTime(4000); });
      expect(target.textContent).toContain('440 MB of 2 GB · 10.0 MB/s');
      await act(async () => { vi.advanceTimersByTime(4000); });
      expect(target.textContent).toContain('0.0 MB/s');
    } finally {
      await act(async () => root.unmount());
      vi.useRealTimers();
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    }
  });

  it('shows local model download and tool states in the Settings picker', () => {
    const markup = renderToStaticMarkup(<FoundryLocalChatPicker
      status={{
        endpoint: 'http://127.0.0.1:54321/v1',
        models: [{
          alias: 'ready',
          id: 'ready-opaque:2',
          displayName: 'Ready GPU',
          device: 'GPU',
          defaultVariant: true,
          runtimeSetupRequired: true,
          cached: false,
          supportsToolCalling: true,
        }],
        selectedModel: null,
        serviceRunning: false,
        download: {
          modelId: 'ready-opaque:2',
          state: 'downloading',
          progress: 45,
          message: 'Downloading the model.',
        },
      }}
      selectedModel="ready-opaque:2"
      toolsOnly
      busy={false}
      message=""
      onSelect={noOp}
      onToolsOnlyChange={noOp}
      onRefresh={noOp}
      onUse={noOp}
      onDownload={noOp}
      onCancelDownload={noOp}
      onRetryDownload={noOp}
    />);

    expect(markup).toContain('Tools ready');
    expect(markup).toContain('Downloading model');
    expect(markup).toContain('ready-opaque:2');
    expect(markup).toContain('installs the GPU runtime');
    expect(markup).toContain('Cancel download');
    expect(markup).toContain('Size unavailable · Speed unavailable');
  });

  it.each(['chat', 'decision'] as const)('compares %s hardware without treating a catalog entry as a successful test', (kind) => {
    const model = {
      alias: 'model', id: 'model-cuda:1', displayName: 'Model', cached: false,
      device: 'GPU' as const, runtimeSetupRequired: false, defaultVariant: true,
      executionProvider: 'CUDAExecutionProvider', runtimeUnavailable: true, downloadMb: 500,
      supportsToolCalling: true,
    };
    const markup = renderToStaticMarkup(<FoundryLocalChatPicker kind={kind}
      status={{ models: [model], selectedModel: null, serviceRunning: false, endpoint: '', download: null,
        hardware: { cpu: 'Test CPU', gpu: 'Test GPU', npu: 'Test NPU', freeRam: 2 ** 32, totalRam: 2 ** 33 } }}
      selectedModel={model.id} toolsOnly={false} busy={false} message=""
      onSelect={noOp} onToolsOnlyChange={noOp} onRefresh={noOp} onUse={noOp} onDownload={noOp}
      onCancelDownload={noOp} onRetryDownload={noOp} />);
    expect(markup).toContain('No CUDA runtime found');
    expect(markup).toContain('500 MB');
    expect(markup).toContain('Installed size unknown');
    expect(markup).toContain('4.0 GiB free of 8.0 GiB');
    expect(markup).toContain('Test NPU');
    expect(markup).not.toContain('Download model');
    expect(markup).not.toContain('Use this model');
  });

  it('switches Decision independently of the chat connection controls', () => {
    const base = props();
    const markup = renderToStaticMarkup(<SettingsPanel {...base} desktopApp providerSettings={{
      ...base.providerSettings,
      modelProvider: 'azure',
      responsesDeployment: 'azure-chat',
      decisionProvider: 'local',
      decisionDeployment: 'azure-decision',
      localDecisionModel: 'kev-0.8b-generic-gpu:2',
    }} />);
    const start = markup.indexOf('<section class="settings-section" aria-labelledby="decision-provider-title"');
    expect(start).toBeGreaterThan(-1);
    const decision = markup.slice(start, markup.indexOf('</section>', start));
    expect(markup).toContain('azure-chat');
    expect(decision).toContain('kev-0.8b-generic-gpu:2');
    expect(decision).not.toContain('azure-decision');
    expect(decision).not.toContain('type="password"');
  });

  it('keeps each custom token draft with its endpoint and role', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const base = props();
    const target = document.createElement('div');
    const root = createRoot(target);
    const save = vi.fn(async () => ({ ok: true }));
    const render = (endpoint: string) => act(async () => root.render(<SettingsPanel {...base} desktopApp
      onSaveConnectionKey={save}
      providerSettings={{ ...base.providerSettings, modelProvider: 'custom', decisionProvider: 'custom',
        customEndpoint: endpoint, customDeployment: 'chat', customDecisionEndpoint: 'https://decision.example/v1',
        customDecisionDeployment: 'judge' }} />));
    try {
      await render('https://model.example/v1');
      const sections = ['model-provider-title', 'decision-provider-title'].map(id =>
        target.querySelector<HTMLElement>(`section[aria-labelledby="${id}"]`)!);
      const token = (i: number) => sections[i].querySelector<HTMLInputElement>('input[type=password]')!;
      const enter = (i: number, value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(token(i), value);
        token(i).dispatchEvent(new Event('input', { bubbles: true }));
      });
      await enter(0, 'synthetic-inference-token');
      await enter(1, 'synthetic-decision-token');
      await render('https://other.example/v1');
      expect(token(0).value).toBe('');
      expect(token(1).value).toBe('synthetic-decision-token');
      await act(async () => [...sections[1].querySelectorAll('button')].find(b => b.textContent === 'Save')!.click());
      expect(save).toHaveBeenCalledWith('custom-decision', 'https://decision.example/v1', 'synthetic-decision-token');
    } finally {
      await act(async () => root.unmount());
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    }
  });
});
