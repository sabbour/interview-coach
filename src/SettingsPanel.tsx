import { useState, type ReactNode, type RefObject } from 'react';
import type { Character, InterviewSettings, SavedAttempt } from './attempts';
import { answeredCount } from './attempts';
import { Icon } from './ui';
import type {
  FoundryLocalModelStatusReply,
  ConnectionErrorCode,
  ConnectionKeyResult,
  ConnectionKeyStatusReply,
  ConnectionService,
  ProviderSettings,
  SpeechCaptureStatusReply,
  SpeechStatusReply,
} from '../desktop/contracts';

export const MAI_VOICE_URI = 'mai-voice-2';

export type LocalVoice = {
  voiceURI: string;
  name: string;
  lang: string;
};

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
  providerSettings: ProviderSettings;
  connectionTests: Record<'responses' | 'decision' | 'speech', { pending: boolean; message: string; ok: boolean | null }>;
  speechPreviewMessage: string;
  onSettingsChange: (settings: InterviewSettings) => void;
  onProviderSettingsChange: (settings: ProviderSettings) => void;
  onPreview: () => void;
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
  activeCall: boolean;
  onRefresh: () => void;
  onResume: (attempt: SavedAttempt) => void;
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

function connectionErrorCopy(code: ConnectionErrorCode) {
  switch (code) {
    case 'endpoint_invalid': return 'Endpoint is invalid. Check the URL and route.';
    case 'key_required': return 'Enter an API key for this endpoint.';
    case 'store_unavailable': return 'Windows Credential Manager is unavailable.';
    case 'access_denied': return 'Windows denied access to the saved key.';
    case 'rate_limited': return 'The service is rate limited. Try again shortly.';
    case 'timeout': return 'The connection test timed out.';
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
  const configured = status.endpoint === endpoint && status.configured;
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
      <label>
        API key
        <input
          type="password"
          value={draftKey}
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
        <span className="connection-key-status" role="status">
          {configured ? 'Configured for this endpoint' : 'Key not saved'}
        </span>
        <div>
          <button className="secondary-button" type="button" onClick={save} disabled={busy}>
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
      {(statusError || message) && (
        <p className="connection-test is-error" role="status">
          {message || connectionErrorCopy(statusError!)}
        </p>
      )}
      <button
        className="secondary-button connection-key-test"
        type="button"
        onClick={() => onTest(draftKey.trim() ? draftKey : undefined)}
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
  activeCall,
  onRefresh,
  onResume,
  onDelete,
}: SettingsPanelProps) {
  const speechReady = Boolean(desktopApp && speechStatus?.ready);
  const speechStatusText = speechStatus?.backend === 'azure'
    ? 'MAI Voice 2 is ready'
    : speechStatus?.backend === 'fixture'
      ? 'Fixture voice'
      : providerSettings.speechEndpoint.trim()
        ? 'Save a key for this endpoint to use MAI Voice 2.'
        : 'Set a Speech endpoint to use MAI Voice 2.';
  const captureStatusText = speechCaptureStatus?.backend === 'foundry-local'
    ? 'Foundry Local is ready'
    : speechCaptureStatus?.backend === 'fixture'
      ? 'Fixture transcription'
      : 'Use browser recognition or type while the model is unavailable.';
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
  return (
    <main className="settings-screen" aria-labelledby="settings-title">
      <header className="settings-brand-bar">
        <button ref={closeRef} className="brand" type="button" onClick={onClose}>
          <Icon name="arrow-left" />
          Interview Coach
        </button>
      </header>
      <div className="settings-content">
        <div className="settings-heading">
          <h1 id="settings-title">Settings</h1>
          <p>Set up your next interview and manage the ones you save.</p>
        </div>

        <section className="settings-section" aria-labelledby="interviewer-settings-title">
          <div className="settings-section-heading">
            <h2 id="interviewer-settings-title">Interviewer</h2>
            <span>Applies to your next interview</span>
          </div>
          <div className="settings-row settings-row--voice">
            <div>
              <h3>Voice</h3>
              <p>Choose how the interviewer sounds.</p>
              {desktopApp && speechStatus && (
                <p className="speech-status" role="status">{speechStatusText}</p>
              )}
              {speechPreviewMessage && <p className="speech-status" role="status">{speechPreviewMessage}</p>}
            </div>
            <div className="settings-control-group">
              <label className="sr-only" htmlFor="voice-choice">Voice</label>
              <select
                id="voice-choice"
                value={speechReady && settings.voiceURI === MAI_VOICE_URI
                  ? MAI_VOICE_URI
                  : voices.some((voice) => voice.voiceURI === settings.voiceURI) ? settings.voiceURI : ''}
                disabled={!voices.length && !speechReady}
                onChange={(event) => onSettingsChange({ ...settings, voiceURI: event.target.value })}
              >
                {!voices.length && !speechReady && <option value="">No local voice found</option>}
                {voices.length > 0 && <option value="">Default local voice</option>}
                {speechReady && (
                  <option value={MAI_VOICE_URI}>
                    {speechStatus?.backend === 'fixture' ? 'MAI Voice 2 · fixture' : 'MAI Voice 2'}
                  </option>
                )}
                {voices.map((voice) => (
                  <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} · {voice.lang}</option>
                ))}
              </select>
              <button className="secondary-button preview-button" type="button" onClick={onPreview} disabled={!voices.length && !speechReady}>
                <Icon name="play" size={16} />
                Preview
              </button>
            </div>
          </div>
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
        </section>

        <section className="settings-section" aria-labelledby="audio-settings-title">
          <h2 id="audio-settings-title">Audio</h2>
          <div className="settings-row settings-row--audio">
            <div>
              <h3>Microphone</h3>
              <p>Foundry Local keeps microphone audio on this PC. Browser recognition and typing remain available.</p>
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
                  <p>Audio stays in memory. Only final text enters the interview.</p>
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
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={onTestLocalModel}
                    disabled={!localModelStatus?.ready || localModelTestRunning}
                  >
                    {localModelTestRunning ? 'Testing…' : 'Test transcription'}
                  </button>
                </div>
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
                    <div><h3>Foundry Responses</h3><p>Shared by Interviewer and Coach.</p></div>
                  </div>
                  <label>Responses endpoint<input value={providerSettings.responsesEndpoint} onChange={(event) => updateProvider('responsesEndpoint', event.target.value)} autoComplete="url" /></label>
                  <label>Deployment<input value={providerSettings.responsesDeployment} onChange={(event) => updateProvider('responsesDeployment', event.target.value)} /></label>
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
                    <div><h3>Decision shadow</h3><p>Optional. Kept off the live interview path.</p></div>
                  </div>
                  <label>SystemOne endpoint<input value={providerSettings.decisionEndpoint} onChange={(event) => updateProvider('decisionEndpoint', event.target.value)} autoComplete="url" /></label>
                  <label>Decision deployment<input value={providerSettings.decisionDeployment} onChange={(event) => updateProvider('decisionDeployment', event.target.value)} /></label>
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
                  <div className="connection-fields">
                    <label>Region<input value={providerSettings.speechRegion} onChange={(event) => updateProvider('speechRegion', event.target.value)} /></label>
                    <label>Locale<input value={providerSettings.speechLocale} onChange={(event) => updateProvider('speechLocale', event.target.value)} /></label>
                  </div>
                  <label>Voice<input value={providerSettings.speechVoice} onChange={(event) => updateProvider('speechVoice', event.target.value)} /></label>
                </ConnectionKeyControls>
                {statusTest('speech')}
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
                  </div>
                  <div className="saved-attempt-actions">
                    <button className="secondary-button" type="button" disabled={activeCall} onClick={() => onResume(attempt)}>
                      Resume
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
