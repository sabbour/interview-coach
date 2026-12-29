// @vitest-environment happy-dom

import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import packageJson from '../package.json';
import {
  FoundryLocalChatPicker,
  localChatCapabilityLabel,
  localChatModelsForToolMode,
  localChatVariantLabel,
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
      connectionTests: {
        responses: { pending: false, message: '', ok: null },
        decision: { pending: false, message: '', ok: null },
        speech: { pending: false, message: '', ok: null },
      },
      speechPreviewMessage: {},
      onSettingsChange: noOp,
      onProviderSettingsChange: noOp,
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

  it('filters local models by explicit tool capability without treating unknown as supported', () => {
    const models = [
      { alias: 'ready', id: 'ready-cpu:1', displayName: 'Ready', cached: true, supportsToolCalling: true },
      { alias: 'plain', id: 'plain-cpu:1', displayName: 'Plain', cached: true, supportsToolCalling: false },
      { alias: 'unknown', id: 'unknown-cpu:1', displayName: 'Unknown', cached: true, supportsToolCalling: null },
    ] as const;

    expect(localChatModelsForToolMode(models, true).map(({ id }) => id)).toEqual(['ready-cpu:1']);
    expect(localChatModelsForToolMode(models, false)).toHaveLength(3);
    expect(localChatCapabilityLabel(null)).toBe('Tool support unknown');
    expect(localChatCapabilityLabel(false)).toBe('Plain chat');
    expect(localChatVariantLabel('model-generic-cpu:2')).toBe('CPU variant');
    expect(localChatVariantLabel('model-gpu:2')).toBe('GPU variant');
  });

  it('shows local model download and tool states in the Settings picker', () => {
    const markup = renderToStaticMarkup(<FoundryLocalChatPicker
      status={{
        endpoint: 'http://127.0.0.1:54321/v1',
        models: [{
          alias: 'ready',
          id: 'ready-generic-cpu:2',
          displayName: 'Ready CPU',
          cached: false,
          supportsToolCalling: true,
        }],
        selectedModel: null,
        serviceRunning: false,
        download: {
          modelId: 'ready-generic-cpu:2',
          state: 'downloading',
          progress: 45,
          message: 'Downloading the model.',
        },
      }}
      selectedModel="ready-generic-cpu:2"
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
    expect(markup).toContain('ready-generic-cpu:2');
    expect(markup).toContain('Cancel download');
  });
});
