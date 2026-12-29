import { useEffect, useId, useState, type ReactNode, type RefObject } from 'react';
import type { Character, InterviewSettings, SavedAttempt } from './attempts';
import { answeredCount } from './attempts';
import { BrandMark, Icon } from './ui';
import { PracticeModeLaunch, type PracticeLaunch } from './PracticeModeLaunch';
import { WindowControls } from './WindowControls';
import { keyFieldPresentation } from './connection-key-ui';
import type { MicrophoneChoice } from './microphones';
import {
  MAI_VOICE_URI,
  setRoleVoiceURI,
  voiceURIForRole,
  type LocalVoice,
  type VoiceRole,
} from './voice-settings';
import type {
  FoundryLocalChatStatusReply,
  FoundryLocalModelStatusReply,
  ConnectionErrorCode,
  ConnectionKeyResult,
  ConnectionKeyStatusReply,
  ConnectionService,
  DiagnosticLogStatusReply,
  ProviderSettings,
  SpeechCaptureStatusReply,
  SpeechStatusReply,
} from '../desktop/contracts';
import { isLoopbackFoundryEndpoint } from '../desktop/contracts';
import { MAX_FOLLOW_UPS_PER_QUESTION } from './agent/types';
import packageJson from '../package.json';

type SettingsPanelProps = {
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  settings: InterviewSettings;
  voices: LocalVoice[];
  desktopApp: boolean;
  speechStatus: SpeechStatusReply | null;
  speechCaptureStatus: SpeechCaptureStatusReply | null;
  localModelStatus: FoundryLocalModelStatusReply | null;
  localModelTestMessage: string;
  localModelTestRunning: boolean;
  localModelTestTranscript: string;
  localModelTestInterimTranscript: string;
  microphoneDevices: MicrophoneChoice[];
  microphoneDeviceId: string;
  microphoneDeviceMissing: boolean;
  onMicrophoneDeviceChange: (deviceId: string) => void;
  providerSettings: ProviderSettings;
  connectionTests: Record<'responses' | 'decision' | 'speech', { pending: boolean; message: string; ok: boolean | null }>;
  speechPreviewMessage: Partial<Record<VoiceRole, string>>;
  onSettingsChange: (settings: InterviewSettings) => void;
  onProviderSettingsChange: (settings: ProviderSettings) => void;
  onPreview: (role: VoiceRole) => void;
  onDownloadModel: () => void;
  onCancelModelDownload: () => void;
  onRetryModel: () => void;
  onTestLocalModel: () => void;
  onTestResponses: (draftKey?: string) => void;
  onTestDecision: (draftKey?: string) => void;
  onTestSpeech: (draftKey?: string) => void;
  connectionKeyStatuses: Record<ConnectionService, ConnectionKeyStatusReply & { endpoint: string }>;
  onSaveConnectionKey: (service: ConnectionService, endpoint: string, draftKey: string) => Promise<ConnectionKeyResult>;
  onRemoveConnectionKey: (service: ConnectionService, endpoint: string) => Promise<ConnectionKeyResult>;
  micTestStatus: string;
  micTestRunning: boolean;
  onMicTest: () => void;
  attempts: SavedAttempt[];
  attemptsLoading: boolean;
  attemptsError: string;
  onRefresh: () => void;
  onResume: (attempt: SavedAttempt) => void;
  onStartFresh: (attempt: SavedAttempt) => void;
  onPracticeMode: (attempt: SavedAttempt, launch: PracticeLaunch) => void;
  onDelete: (attempt: SavedAttempt) => void;
};

const characterLabels: Record<Character, string> = {
  supportive: 'Supportive',
  neutral: 'Neutral',
  challenging: 'Challenging',
};

const characterHelp: Record<Character, string> = {
  supportive: 'Gives you more time to think before following up.',
  neutral: 'Keeps follow-up questions direct and balanced.',
  challenging: 'Tests your choices with more direct follow-up questions.',
};

function RoleVoiceControl({
  role,
  settings,
  voices,
  speechReady,
  speechStatus,
  speechPreviewMessage,
  onSettingsChange,
  onPreview,
}: {
  role: VoiceRole;
  settings: InterviewSettings;
  voices: LocalVoice[];
  speechReady: boolean;
  speechStatus: SpeechStatusReply | null;
  speechPreviewMessage: Partial<Record<VoiceRole, string>>;
  onSettingsChange: (settings: InterviewSettings) => void;
  onPreview: (role: VoiceRole) => void;
}) {
  const voiceURI = voiceURIForRole(settings, role);
  const title = role === 'interviewer' ? 'Interviewer' : 'Coach';
  const defaultVoice = voices[role === 'coach' ? 1 : 0] ?? voices[0];
  const selectedValue = voiceURI === MAI_VOICE_URI && speechReady
    ? MAI_VOICE_URI
    : voices.some((voice) => voice.voiceURI === voiceURI)
      ? voiceURI
      : '';
  const noVoice = !voices.length && !speechReady;
  return (
    <div className="settings-row settings-row--voice">
      <div>
        <h3>Voice</h3>
        <p>Choose how the {role} sounds.</p>
        {role === 'interviewer' && speechStatus && (
          <p className="speech-status" role="status">
            {speechStatus.backend === 'azure'
              ? 'MAI Voice 2 is ready'
              : speechStatus.backend === 'fixture'
                ? 'Fixture voice'
                : 'Save a key for this Speech endpoint to use MAI Voice 2.'}
          </p>
        )}
        {role === 'coach' && voices.length === 1 && (
          <p className="settings-help">Only one local voice is installed. Coach uses this voice as a fallback.</p>
        )}
        {speechPreviewMessage[role] && (
          <p className="speech-status" role="status">{speechPreviewMessage[role]}</p>
        )}
      </div>
      <div className="settings-control-group">
        <label className="sr-only" htmlFor={`${role}-voice-choice`}>{title} voice</label>
        <select
          id={`${role}-voice-choice`}
          value={selectedValue}
          disabled={noVoice}
          onChange={(event) => onSettingsChange(setRoleVoiceURI(settings, role, event.target.value))}
        >
          {noVoice && <option value="">No local voice found</option>}
          {voices.length > 0 && (
            <option value="">
              {defaultVoice
                ? `Default local voice · ${defaultVoice.name}`
                : 'Default local voice'}
            </option>
          )}
          {speechReady && (
            <option value={MAI_VOICE_URI}>
              {speechStatus?.backend === 'fixture' ? 'MAI Voice 2 · fixture' : 'MAI Voice 2'}
            </option>
          )}
          {voices.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>
          ))}
        </select>
        <button
          className="secondary-button preview-button"
          type="button"
          aria-label={`Preview ${role} voice`}
          onClick={() => onPreview(role)}
          disabled={noVoice}
        >
          <Icon name="play" size={16} />
          Preview
        </button>
      </div>
    </div>
  );
}

function connectionErrorCopy(code: ConnectionErrorCode) {
  switch (code) {
    case 'endpoint_invalid': return 'Endpoint is invalid. Check the URL and route.';
    case 'key_required': return 'Enter an API key for this endpoint.';
    case 'store_unavailable': return 'Windows Credential Manager is unavailable.';
    case 'access_denied': return 'Windows denied access to the saved key.';
    case 'rate_limited': return 'The service is rate limited. Try again shortly.';
    case 'timeout': return 'The request timed out. Try again.';
    case 'redirect_rejected': return 'The service redirect was rejected.';
    case 'provider_unavailable': return 'The service is unavailable. Check the endpoint and deployment.';
  }
}

function ConnectionKeyControls({
  service,
  endpoint,
  status,
  pending,
  onTest,
  onSave,
  onRemove,
  children,
}: {
  service: ConnectionService;
  endpoint: string;
  status: ConnectionKeyStatusReply & { endpoint: string };
  pending: boolean;
  onTest: (draftKey?: string) => void;
  onSave: (service: ConnectionService, endpoint: string, draftKey: string) => Promise<ConnectionKeyResult>;
  onRemove: (service: ConnectionService, endpoint: string) => Promise<ConnectionKeyResult>;
  children: ReactNode;
}) {
  const [draftKey, setDraftKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const presentation = keyFieldPresentation(endpoint, status, draftKey);
  const keyRequired = service !== 'foundry' || !isLoopbackFoundryEndpoint(endpoint);
  const configured = presentation.configured;
  const statusId = useId();
  const statusError = status.endpoint === endpoint ? status.error : undefined;

  const save = async () => {
    if (!draftKey.trim()) {
      setMessage('Enter an API key to save.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await onSave(service, endpoint, draftKey);
      if (result.ok) setDraftKey('');
      else setMessage(connectionErrorCopy(result.error ?? 'store_unavailable'));
    } catch {
      setMessage(connectionErrorCopy('store_unavailable'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setDraftKey('');
    setBusy(true);
    setMessage('');
    try {
      const result = await onRemove(service, endpoint);
      if (!result.ok) setMessage(connectionErrorCopy(result.error ?? 'store_unavailable'));
    } catch {
      setMessage(connectionErrorCopy('store_unavailable'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {children}
      {keyRequired ? (
        <>
          <label>
            API key
            <input
              type="password"
              value={draftKey}
              placeholder={presentation.placeholder}
              aria-describedby={statusId}
              maxLength={4096}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => {
                setDraftKey(event.target.value);
                setMessage('');
              }}
            />
          </label>
          <div className="connection-key-actions">
            <span id={statusId} className="connection-key-status" role="status">
              {presentation.statusText}
            </span>
            <div>
              <button className="secondary-button" type="button" onClick={save} disabled={busy || !presentation.canSave}>
                {busy ? 'Saving…' : 'Save'}
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => { setDraftKey(''); setMessage(''); }}
                disabled={busy}
              >
                Cancel
              </button>
              <button className="secondary-button" type="button" onClick={remove} disabled={busy || !configured}>
                Remove
              </button>
            </div>
          </div>
        </>
      ) : (
        <p id={statusId} className="connection-key-status" role="status">
          No API key is required for this loopback endpoint.
        </p>
      )}
      {(statusError || message) && (
        <p className="connection-test is-error" role="status">
          {message || connectionErrorCopy(statusError!)}
        </p>
      )}
      <button
        className="secondary-button connection-key-test"
        type="button"
        onClick={() => onTest(presentation.testDraft)}
        disabled={pending}
      >
        {pending ? 'Testing…' : 'Test'}
      </button>
    </>
  );
}

export function SettingsPanel({
  closeRef,
  onClose,
  settings,
  voices,
  desktopApp,
  speechStatus,
  speechCaptureStatus,
  localModelStatus,
  localModelTestMessage,
  localModelTestRunning,
  localModelTestTranscript,
  localModelTestInterimTranscript,
  microphoneDevices,
  microphoneDeviceId,
  microphoneDeviceMissing,
  onMicrophoneDeviceChange,
  providerSettings,
  connectionTests,
  speechPreviewMessage,
  onSettingsChange,
  onProviderSettingsChange,
  onPreview,
  onDownloadModel,
  onCancelModelDownload,
  onRetryModel,
  onTestLocalModel,
  onTestResponses,
  onTestDecision,
  onTestSpeech,
  connectionKeyStatuses,
  onSaveConnectionKey,
  onRemoveConnectionKey,
  micTestStatus,
  micTestRunning,
  onMicTest,
  attempts,
  attemptsLoading,
  attemptsError,
  onRefresh,
  onResume,
  onStartFresh,
  onPracticeMode,
  onDelete,
}: SettingsPanelProps) {
  const [diagnosticStatus, setDiagnosticStatus] = useState<DiagnosticLogStatusReply | null>(null);
  const [diagnosticMessage, setDiagnosticMessage] = useState('');
  const [localChat, setLocalChat] = useState<FoundryLocalChatStatusReply | null>(null);
  const [localChatModel, setLocalChatModel] = useState('');
  const [localChatMessage, setLocalChatMessage] = useState('');
  const [localChatBusy, setLocalChatBusy] = useState(false);
  useEffect(() => {
    const diagnostics = window.interviewCoach?.diagnostics;
    if (!desktopApp || !diagnostics) return;
    void diagnostics.status().then(setDiagnosticStatus, () => {
      setDiagnosticMessage('Log status could not be read.');
    });
  }, [desktopApp]);
  const openLogsFolder = async () => {
    const diagnostics = window.interviewCoach?.diagnostics;
    if (!diagnostics) return;
    setDiagnosticMessage('');
    try {
      const [status, result] = await Promise.all([
        diagnostics.status(),
        diagnostics.openLogsFolder(),
      ]);
      setDiagnosticStatus(status);
      setDiagnosticMessage(result.message);
    } catch {
      setDiagnosticMessage('The logs folder could not be opened. Open the location shown below.');
    }
  };
  const speechReady = Boolean(desktopApp && speechStatus?.ready);
  const captureStatusText = speechCaptureStatus?.backend === 'foundry-local'
    ? 'Foundry Local is ready'
    : speechCaptureStatus?.backend === 'fixture'
      ? 'Fixture transcription'
      : 'Type your answers until the local model is ready.';
  const statusTest = (key: 'responses' | 'decision' | 'speech') => {
    const test = connectionTests[key];
    return test.message ? (
      <p className={`connection-test${test.ok === false ? ' is-error' : ''}`} role="status">
        {test.pending ? 'Testing…' : test.message}
      </p>
    ) : null;
  };
  const updateProvider = (field: keyof ProviderSettings, value: string) => {
    onProviderSettingsChange({ ...providerSettings, [field]: value });
  };
  const discoverLocalChat = async () => {
    if (!window.interviewCoach) return;
    setLocalChatBusy(true);
    setLocalChatMessage('');
    try {
      const status = await window.interviewCoach.foundryLocal.chatModels();
      setLocalChat(status);
      const existing = status.models.find((model) =>
        model.id === providerSettings.responsesDeployment
        || model.alias === providerSettings.responsesDeployment);
      setLocalChatModel(existing?.id ?? status.models.find((model) => model.cached)?.id ?? '');
    } catch {
      setLocalChatMessage('Foundry Local models could not be read. Use the manual endpoint below.');
    } finally {
      setLocalChatBusy(false);
    }
  };
  const startLocalChat = async () => {
    if (!window.interviewCoach || !localChatModel) return;
    setLocalChatBusy(true);
    setLocalChatMessage('');
    try {
      const status = await window.interviewCoach.foundryLocal.startChatModel(localChatModel);
      setLocalChat(status);
      onProviderSettingsChange({
        ...providerSettings,
        responsesEndpoint: status.endpoint,
        responsesDeployment: status.selectedModel ?? localChatModel,
      });
      setLocalChatMessage('Foundry Local is ready. Select Test to confirm the model.');
    } catch {
      setLocalChatMessage('The selected model could not start. Download it with Foundry Local, then try again.');
    } finally {
      setLocalChatBusy(false);
    }
  };
  return (
    <main className="settings-screen" aria-labelledby="settings-title">
      <header className="settings-brand-bar">
        <button ref={closeRef} className="brand" type="button" onClick={onClose}>
          <Icon name="arrow-left" />
          <BrandMark size={18} />
          <span>Interview Coach</span>
        </button>
        <WindowControls />
      </header>
      <div className="settings-content">
        <div className="settings-heading">
          <h1 id="settings-title">Settings</h1>
          <span className="settings-version">Version {packageJson.version}</span>
          <p>Set up your next interview and manage the ones you save.</p>
        </div>

        <section className="settings-section" aria-labelledby="interviewer-settings-title">
          <div className="settings-section-heading">
            <h2 id="interviewer-settings-title">Interviewer</h2>
            <span>Applies to your next interview</span>
          </div>
          <RoleVoiceControl
            role="interviewer"
            settings={settings}
            voices={voices}
            speechReady={speechReady}
            speechStatus={desktopApp ? speechStatus : null}
            speechPreviewMessage={speechPreviewMessage}
            onSettingsChange={onSettingsChange}
            onPreview={onPreview}
          />
          <div className="settings-row settings-row--character">
            <div>
              <h3>Character</h3>
              <p>Choose how the interviewer follows up.</p>
            </div>
            <div className="character-options" role="group" aria-label="Interviewer character">
              {(Object.keys(characterLabels) as Character[]).map((character) => (
                <button
                  key={character}
                  type="button"
                  aria-pressed={settings.character === character}
                  className={settings.character === character ? 'is-selected' : ''}
                  onClick={() => onSettingsChange({ ...settings, character })}
                >
                  {characterLabels[character]}
                </button>
              ))}
            </div>
            <p className="settings-help settings-help--right">{characterHelp[settings.character]}</p>
          </div>
          <div className="settings-row settings-row--probe-limit">
            <div>
              <h3>Follow-up questions</h3>
              <p>
                {settings.maxFollowUpsPerQuestion === 0
                  ? 'Move to the next question without follow-ups.'
                  : `Ask up to ${settings.maxFollowUpsPerQuestion} follow-up questions before moving on.`}
              </p>
            </div>
            <div className="settings-control-group">
              <label htmlFor="max-follow-ups">Maximum per question</label>
              <select
                id="max-follow-ups"
                value={settings.maxFollowUpsPerQuestion}
                onChange={(event) => onSettingsChange({
                  ...settings,
                  maxFollowUpsPerQuestion: Number(event.target.value),
                })}
              >
                {Array.from({ length: MAX_FOLLOW_UPS_PER_QUESTION + 1 }, (_, count) => (
                  <option key={count} value={count}>{count}</option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="coach-settings-title">
          <div className="settings-section-heading">
            <h2 id="coach-settings-title">Coach</h2>
            <span>Applies to your next interview</span>
          </div>
          <RoleVoiceControl
            role="coach"
            settings={settings}
            voices={voices}
            speechReady={speechReady}
            speechStatus={desktopApp ? speechStatus : null}
            speechPreviewMessage={speechPreviewMessage}
            onSettingsChange={onSettingsChange}
            onPreview={onPreview}
          />
        </section>

        <section className="settings-section" aria-labelledby="audio-settings-title">
          <h2 id="audio-settings-title">Audio</h2>
          <div className="settings-row settings-row--audio">
            <div>
              <h3>Microphone</h3>
              <p>
                {desktopApp
                  ? 'Foundry Local keeps microphone audio on this PC. You can always type instead.'
                  : 'Foundry Local keeps microphone audio on this PC. Browser recognition and typing remain available.'}
              </p>
              {desktopApp && (
                <p className="speech-status" role="status">{captureStatusText}</p>
              )}
            </div>
            {!desktopApp && (
              <div className="settings-control-group settings-mic-controls">
                <span className="settings-status" aria-live="polite">{micTestStatus}</span>
                <button className="secondary-button" type="button" onClick={onMicTest}>
                  {micTestRunning ? 'Stop test' : 'Test microphone'}
                </button>
              </div>
            )}
          </div>
        </section>

        {desktopApp && (
          <>
            <section className="settings-section" aria-labelledby="local-transcription-title">
              <div className="settings-section-heading">
                <h2 id="local-transcription-title">Local transcription</h2>
                <span>Runs on this PC</span>
              </div>
              <div className="local-model">
                <div>
                  <h3>Nemotron Speech Streaming · Foundry Local</h3>
                  <p>Audio stays on this PC. Test text is temporary and is not added to an interview.</p>
                  <p className="speech-status" role="status">
                    {localModelStatus?.message ?? 'Checking local model…'}
                  </p>
                </div>
                {localModelStatus?.state === 'downloading' && localModelStatus.progress !== null && (
                  <div className="local-model-progress">
                    <progress max={100} value={localModelStatus.progress} aria-label="Model download progress" />
                    <span>{Math.floor(localModelStatus.progress)}%</span>
                  </div>
                )}
                <div className="local-model-actions">
                  {localModelStatus?.state === 'downloading' ? (
                    <button className="secondary-button" type="button" onClick={onCancelModelDownload}>
                      Cancel download
                    </button>
                  ) : localModelStatus?.state === 'not-downloaded' ? (
                    <button className="secondary-button" type="button" onClick={onDownloadModel}>
                      Download model
                    </button>
                  ) : localModelStatus?.state === 'error' ? (
                    <button className="secondary-button" type="button" onClick={onRetryModel}>
                      Retry
                    </button>
                  ) : null}
                  <label className="microphone-picker" htmlFor="microphone-device">
                    <span>Microphone</span>
                    <select
                      id="microphone-device"
                      value={microphoneDeviceId}
                      onChange={(event) => onMicrophoneDeviceChange(event.target.value)}
                      disabled={localModelTestRunning}
                    >
                      <option value="">System default</option>
                      {microphoneDevices.map((device) => (
                        <option key={device.deviceId} value={device.deviceId}>{device.label}</option>
                      ))}
                      {microphoneDeviceMissing && (
                        <option value={microphoneDeviceId}>Selected microphone unavailable</option>
                      )}
                    </select>
                  </label>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={onTestLocalModel}
                    disabled={!localModelStatus?.ready
                      || !speechCaptureStatus?.ready
                      || microphoneDeviceMissing}
                  >
                    <Icon name={localModelTestRunning ? 'stop' : 'mic'} size={16} />
                    {localModelTestRunning ? 'Stop test' : 'Test microphone'}
                  </button>
                </div>
                {microphoneDeviceMissing && (
                  <p className="connection-test is-error" role="status">
                    The selected microphone is unavailable. Choose another microphone, then retry.
                  </p>
                )}
                {localModelTestTranscript && (
                  <p className="local-model-transcript" role="status">
                    <strong>Captured words</strong>
                    <span>{localModelTestTranscript}</span>
                  </p>
                )}
                {localModelTestRunning && localModelTestInterimTranscript && (
                  <p className="capture-interim capture-interim--settings" role="status" aria-live="polite">
                    <strong>Live transcript · not saved</strong>
                    <span>{localModelTestInterimTranscript}</span>
                  </p>
                )}
                {localModelTestMessage && <p className="connection-test" role="status">{localModelTestMessage}</p>}
              </div>
            </section>

            <section className="settings-section" aria-labelledby="azure-connections-title">
              <div className="settings-section-heading">
                <h2 id="azure-connections-title">Azure connections</h2>
                <span>Saved for the next interview</span>
              </div>
              <p className="connection-note">Active interviews keep their saved connection settings. Tests use synthetic requests.</p>

              <div className="connection-row">
                <ConnectionKeyControls
                  key={`foundry:${providerSettings.responsesEndpoint}`}
                  service="foundry"
                  endpoint={providerSettings.responsesEndpoint}
                  status={connectionKeyStatuses.foundry}
                  pending={connectionTests.responses.pending}
                  onTest={onTestResponses}
                  onSave={onSaveConnectionKey}
                  onRemove={onRemoveConnectionKey}
                >
                  <div className="connection-row-heading">
                    <div><h3>Foundry model</h3><p>Shared by Interviewer and Coach.</p></div>
                  </div>
                  <label>Endpoint<input value={providerSettings.responsesEndpoint} onChange={(event) => updateProvider('responsesEndpoint', event.target.value)} autoComplete="url" /></label>
                  <label>Deployment or model<input value={providerSettings.responsesDeployment} onChange={(event) => updateProvider('responsesDeployment', event.target.value)} /></label>
                  <div className="local-chat-provider">
                    <p className="connection-note">
                      Use a model managed by the Foundry Local SDK. The app derives the endpoint and model name.
                    </p>
                    {!localChat && (
                      <button className="secondary-button" type="button" onClick={discoverLocalChat} disabled={localChatBusy}>
                        {localChatBusy ? 'Loading…' : 'Discover local models'}
                      </button>
                    )}
                    {localChat && (
                      <>
                        <label>
                          Foundry Local model
                          <select value={localChatModel} onChange={(event) => setLocalChatModel(event.target.value)}>
                            <option value="">Select a downloaded model</option>
                            {localChat.models.map((model) => (
                              <option key={model.id} value={model.id} disabled={!model.cached}>
                                {model.displayName} · {model.id}{model.cached ? '' : ' · not downloaded'}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="connection-key-actions">
                          <button
                            className="secondary-button"
                            type="button"
                            onClick={discoverLocalChat}
                            disabled={localChatBusy}
                          >
                            Refresh
                          </button>
                          <button
                            className="secondary-button"
                            type="button"
                            onClick={startLocalChat}
                            disabled={localChatBusy || !localChat.models.some((model) =>
                              model.id === localChatModel && model.cached)}
                          >
                            {localChatBusy ? 'Starting…' : 'Use this model'}
                          </button>
                        </div>
                      </>
                    )}
                    {localChatMessage && <p className="connection-test" role="status">{localChatMessage}</p>}
                  </div>
                  <p className="connection-note">
                    Hosted Azure endpoints use Responses. Manual Foundry Local uses <code>/v1/chat/completions</code>.
                    Local mode uses plain chat and validates JSON in the app. It does not use web research tools
                    or provider tool calling.
                  </p>
                </ConnectionKeyControls>
                {statusTest('responses')}
              </div>

              <div className="connection-row">
                <ConnectionKeyControls
                  key={`decision:${providerSettings.decisionEndpoint}`}
                  service="decision"
                  endpoint={providerSettings.decisionEndpoint}
                  status={connectionKeyStatuses.decision}
                  pending={connectionTests.decision.pending}
                  onTest={onTestDecision}
                  onSave={onSaveConnectionKey}
                  onRemove={onRemoveConnectionKey}
                >
                  <div className="connection-row-heading">
                    <div>
                      <h3>Decision-1</h3>
                      <p>Save a key to use Decision-1 during practice.</p>
                    </div>
                  </div>
                  <label>SystemOne endpoint<input value={providerSettings.decisionEndpoint} onChange={(event) => updateProvider('decisionEndpoint', event.target.value)} autoComplete="url" /></label>
                  <label>Decision deployment<input value={providerSettings.decisionDeployment} onChange={(event) => updateProvider('decisionDeployment', event.target.value)} /></label>
                  <div className="settings-row settings-row--decision-coverage">
                    <div>
                      <h4>Quality checks and answer coverage</h4>
                      <p>Decision-1 checks questions, coaching, and submitted answers. Each new interview keeps this choice.</p>
                    </div>
                    <button
                      className="settings-switch"
                      type="button"
                      role="switch"
                      aria-checked={providerSettings.decisionCoverageEnabled}
                      aria-label="Use Decision-1 during practice"
                      onClick={() => onProviderSettingsChange({
                        ...providerSettings,
                        decisionCoverageEnabled: !providerSettings.decisionCoverageEnabled,
                        decisionEnabledDefaultV2: true,
                      })}
                    >
                      <span>{providerSettings.decisionCoverageEnabled ? 'On' : 'Off'}</span>
                      <span className="switch-track" aria-hidden="true"><span /></span>
                    </button>
                  </div>
                </ConnectionKeyControls>
                {statusTest('decision')}
              </div>

              <div className="connection-row">
                <ConnectionKeyControls
                  key={`speech:${providerSettings.speechEndpoint}`}
                  service="speech"
                  endpoint={providerSettings.speechEndpoint}
                  status={connectionKeyStatuses.speech}
                  pending={connectionTests.speech.pending}
                  onTest={onTestSpeech}
                  onSave={onSaveConnectionKey}
                  onRemove={onRemoveConnectionKey}
                >
                  <div className="connection-row-heading">
                    <div><h3>MAI Voice 2</h3><p>Speech output only. No microphone audio is sent to Azure.</p></div>
                  </div>
                  <label>Speech endpoint<input value={providerSettings.speechEndpoint} onChange={(event) => updateProvider('speechEndpoint', event.target.value)} autoComplete="url" /></label>
                  <p className="connection-note">
                    Example regional endpoint: <code>https://eastus.tts.speech.microsoft.com</code>.
                    Use the key and region from the same Speech resource.
                  </p>
                  <div className="connection-fields">
                    <label>Region<input value={providerSettings.speechRegion} onChange={(event) => updateProvider('speechRegion', event.target.value)} /></label>
                    <label>Locale<input value={providerSettings.speechLocale} onChange={(event) => updateProvider('speechLocale', event.target.value)} /></label>
                  </div>
                  <div className="connection-fields">
                    <label>Interviewer voice ID<input value={providerSettings.speechVoice} onChange={(event) => updateProvider('speechVoice', event.target.value)} /></label>
                    <label>Coach voice ID<input value={providerSettings.speechCoachVoice} onChange={(event) => updateProvider('speechCoachVoice', event.target.value)} /></label>
                  </div>
                  <p className="settings-help">
                    Use an ID like <code>en-US-Harper:MAI-Voice-2.1</code>.
                    Fresh defaults use Harper for Interviewer and Sage for Coach.
                    Saved values stay unchanged.
                  </p>
                </ConnectionKeyControls>
                {statusTest('speech')}
              </div>
            </section>

            <section className="settings-section" aria-labelledby="debug-logs-title">
              <div className="settings-section-heading">
                <h2 id="debug-logs-title">Debug logs</h2>
                <span>Stored on this PC</span>
              </div>
              <div className="settings-row settings-row--diagnostics">
                <div>
                  <h3>Application diagnostics</h3>
                  <p>Logs record timestamps, stages, and safe error details. They exclude keys, provider data, interview packets, and answers.</p>
                  <p className="diagnostic-log-path">
                    {diagnosticStatus?.directory ?? '%APPDATA%\\Interview Coach\\logs'}
                    <br />
                    <code>{diagnosticStatus
                      ? diagnosticStatus.filename.split(/[\\/]/).pop()
                      : 'foundry-setup-errors.jsonl'}</code>
                  </p>
                  {diagnosticStatus?.writeError && (
                    <p className="connection-test is-error" role="alert">
                      {diagnosticStatus.writeError === 'entry_too_large'
                        ? 'A log record was too large and was not saved.'
                        : 'Log files could not be written. Check folder access and free disk space.'}
                    </p>
                  )}
                  {diagnosticMessage && <p className="connection-test" role="status">{diagnosticMessage}</p>}
                </div>
                <button className="secondary-button" type="button" onClick={() => void openLogsFolder()}>
                  Open logs folder
                </button>
              </div>
            </section>
          </>
        )}

        <section className="settings-section" aria-labelledby="coaching-settings-title">
          <h2 id="coaching-settings-title">Coaching</h2>
          <div className="settings-row settings-row--coaching">
            <div>
              <h3>Play a sound for coaching cues</h3>
              <p>Visual cues and on-demand feedback stay available.</p>
            </div>
            <button
              className="settings-switch"
              type="button"
              role="switch"
              aria-checked={settings.cueSoundsEnabled}
              onClick={() => onSettingsChange({ ...settings, cueSoundsEnabled: !settings.cueSoundsEnabled })}
            >
              <span>{settings.cueSoundsEnabled ? 'On' : 'Off'}</span>
              <span className="switch-track"><span /></span>
            </button>
          </div>
        </section>

        <section className="settings-section settings-saved" aria-labelledby="saved-interviews-title">
          <div className="settings-section-heading">
            <div>
              <h2 id="saved-interviews-title">Saved interviews</h2>
              <p>Saved interviews stay in this browser until you delete them.</p>
            </div>
            <button className="settings-refresh" type="button" onClick={onRefresh} disabled={attemptsLoading}>
              Refresh
            </button>
          </div>
          {attemptsError ? (
            <div className="settings-error" role="alert">
              <span>{attemptsError}</span>
              <button className="secondary-button" type="button" onClick={onRefresh}>Try again</button>
            </div>
          ) : attemptsLoading && attempts.length === 0 ? (
            <p className="settings-empty" role="status">Loading saved interviews…</p>
          ) : attempts.length === 0 ? (
            <p className="settings-empty">No saved interviews yet.</p>
          ) : (
            <ul className="saved-attempt-list">
              {attempts.map((attempt) => (
                <li className="saved-attempt" key={attempt.id}>
                  <div className="saved-attempt-copy">
                    <strong>{attempt.role}</strong>
                    <span>
                      {answeredCount(attempt)} of {attempt.questions.length} questions answered
                      <span aria-hidden="true"> · </span>
                      {attempt.packet.map(({ name }) => name).join(', ') || 'No interview packet'}
                    </span>
                    <PracticeModeLaunch
                      session={attempt}
                      className="saved-attempt-modes"
                      buttonClassName="secondary-button"
                      onLaunch={(launch) => onPracticeMode(attempt, launch)}
                    />
                  </div>
                  <div className="saved-attempt-actions">
                    {!attempt.completed && (
                      <button className="secondary-button" type="button" onClick={() => onResume(attempt)}>
                        Resume
                      </button>
                    )}
                    <button className="secondary-button" type="button" onClick={() => onStartFresh(attempt)}>
                      Start fresh
                    </button>
                    <button className="delete-attempt" type="button" onClick={() => onDelete(attempt)}>
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
