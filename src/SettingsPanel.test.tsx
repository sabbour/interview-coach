// @vitest-environment happy-dom

import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import packageJson from '../package.json';
import { SettingsPanel } from './SettingsPanel';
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
});
