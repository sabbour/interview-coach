import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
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
  FoundryLocalChatModel,
  FoundryLocalChatStatusReply,
  FoundryLocalModelKind,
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
import { activeModelConnection } from './provider-readiness';
import { isCustomEndpoint, parseCustomHeaders } from '../desktop/contracts';
import type { EndpointConsent } from './preferences';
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
  endpointConsent: EndpointConsent;
  onEndpointConsentChange: (role: keyof EndpointConsent, endpoint?: string) => void;
  connectionTests: Record<'responses' | 'decision' | 'speech', { pending: boolean; message: string; ok: boolean | null }>;
  speechPreviewMessage: Partial<Record<VoiceRole, string>>;
  onSettingsChange: (settings: InterviewSettings) => void;
  onProviderSettingsChange: (settings: ProviderSettings) => void;
  onUseLocalChatModel: (id: string, endpoint: string) => void;
  onUseLocalDecisionModel: (id: string) => void;
  localConnectionReady: boolean;
  localRestoreError: string;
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

export function localChatModelsForToolMode(
  models: readonly FoundryLocalChatModel[],
  toolsOnly: boolean,
) {
  return toolsOnly ? models.filter((model) => model.supportsToolCalling === true) : [...models];
}

export function localChatCapabilityLabel(supportsToolCalling: boolean | null) {
  if (supportsToolCalling === true) return 'Tools ready';
  if (supportsToolCalling === false) return 'Plain chat';
  return 'Tool support unknown';
}

function storage(bytes?: number) {
  if (bytes == null) return 'Unknown';
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${Math.ceil(bytes / 1024 ** 2)} MiB`;
}

function downloadSize(mb: number) {
  return mb >= 1000 ? `${(mb / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 })} GB`
    : `${mb.toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
}

function DownloadProgress({ totalMb, percent }: { totalMb?: number; percent: number | null }) {
  const latest = useRef(percent);
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => { latest.current = percent; }, [percent]);
  useEffect(() => {
    if (!totalMb) return;
    let previous = latest.current;
    let start = performance.now();
    const timer = window.setInterval(() => {
      const current = latest.current;
      const now = performance.now();
      setRate(current !== null && previous !== null && current >= previous && now > start
        ? (current - previous) / 100 * totalMb * 1000 / (now - start) : null);
      previous = current;
      start = now;
    }, 4000);
    return () => window.clearInterval(timer);
  }, [totalMb]);
  const amount = totalMb ? `${percent === null ? '' : `${downloadSize(totalMb * percent / 100)} of `}${downloadSize(totalMb)}`
    : 'Size unavailable';
  return <>
    <progress max={100} value={percent ?? undefined} aria-label="Model download progress" />
    <span>{percent !== null && `${Math.floor(percent)}% · `}{amount} · {
      !totalMb ? 'Speed unavailable' : rate === null ? 'Measuring speed…'
        : `${rate > 0 && rate < 0.1 ? '<0.1' : rate.toFixed(1)} MB/s (estimated)`
    }</span>
  </>;
}

function ModelRequirements({ model, hardware }: {
  model: FoundryLocalChatModel;
  hardware: FoundryLocalChatStatusReply['hardware'];
}) {
  const target = model.device;
  const runtime = model.executionProvider?.replace(/ExecutionProvider$/i, '');
  const requirement = (device: string) => !target ? 'Unknown' : target === device
    ? runtime || `${device} runtime` : device === 'CPU' ? 'Host CPU' : 'Not required';
  const download = model.downloadMb ? `${model.downloadMb.toLocaleString()} MB` : 'Unknown';
  const lowDisk = !model.cached && hardware?.freeDisk != null && model.downloadMb
    && hardware.freeDisk < model.downloadMb * 1_000_000;
  const summary = model.runtimeUnavailable
    ? `No ${runtime || target} runtime found. Choose another variant.`
    : lowDisk ? 'The download exceeds the free disk space. Free space or choose a smaller model.'
      : !target ? 'Hardware compatibility unknown.'
        : model.runtimeSetupRequired ? `Foundry Local installs the ${target} runtime when you start the model. Memory requirements unknown.`
          : `${target} runtime available. Memory requirements unknown.`;
  return <div className="local-fit">
    <p className={model.runtimeUnavailable || lowDisk ? 'local-warning' : ''} role="status">{summary}</p>
    <details>
      <summary>Requirements and this PC</summary>
      <table aria-label="Model requirements and this PC">
        <thead><tr><th>Resource</th><th>Model</th><th>This PC</th></tr></thead>
        <tbody>
          <tr><th>Download</th><td>{download} (estimate)</td><td>{model.cached ? 'Downloaded' : 'Not downloaded'}</td></tr>
          <tr><th>Disk</th><td>{model.cachedBytes != null ? `${storage(model.cachedBytes)} in files` : 'Installed size unknown'}</td><td>{hardware?.freeDisk != null ? `${storage(hardware.freeDisk)} free` : 'Unknown'}</td></tr>
          <tr><th>RAM</th><td>Unknown</td><td>{hardware ? `${storage(hardware.freeRam)} free of ${storage(hardware.totalRam)}` : 'Unknown'}</td></tr>
          <tr><th>CPU</th><td>{requirement('CPU')}</td><td>{hardware?.cpu || 'Unknown'}</td></tr>
          <tr><th>GPU</th><td>{requirement('GPU')}</td><td>{hardware?.gpu || 'Not reported'}</td></tr>
          <tr><th>GPU memory</th><td>{target && target !== 'GPU' ? 'Not required' : 'Unknown'}</td><td>Free memory unknown</td></tr>
          <tr><th>NPU</th><td>{requirement('NPU')}</td><td>{hardware?.npu || 'Not reported'}</td></tr>
        </tbody>
      </table>
      <p>Variant: <code>{model.id}</code>{model.contextLength ? ` · ${model.contextLength.toLocaleString()} tokens of context` : ''}</p>
    </details>
  </div>;
}

export function FoundryLocalChatPicker(props: {
  kind?: FoundryLocalModelKind;
  status: FoundryLocalChatStatusReply;
  selectedModel: string;
  toolsOnly: boolean;
  busy: boolean;
  message: string;
  activeModel?: string;
  onSelect: (modelId: string) => void;
  onToolsOnlyChange: (value: boolean) => void;
  onRefresh: () => void;
  onUse: (modelId: string) => void;
  onDownload: (modelId: string) => void;
  onCancelDownload: () => void;
  onRetryDownload: (modelId: string) => void;
}) {
  const decision = props.kind === 'decision';
  const [device, setDevice] = useState('');
  const [showVariants, setShowVariants] = useState(() =>
    props.status.models.some((model) => model.id === props.selectedModel && !model.defaultVariant));
  const download = props.status.download;
  const hasTools = props.status.models.some((model) => model.supportsToolCalling === true);
  const toolsOnly = props.toolsOnly && hasTools;
  const visible = localChatModelsForToolMode(props.status.models, toolsOnly)
    .filter((model) => showVariants || device || model.defaultVariant)
    .filter((model) => !device || model.device === device);
  const selected = visible.find((model) => model.id === props.selectedModel)
    ?? visible.find((model) => !model.runtimeUnavailable) ?? visible[0];
  return (
    <div className="local-chat-picker">
      <div className="local-chat-picker-heading">
        <label>
          Hardware
          <select disabled={props.busy} value={device} onChange={(event) => setDevice(event.target.value)}>
            <option value="">All hardware</option>
            {(['NPU', 'GPU', 'CPU'] as const).map((kind) => {
              const count = props.status.models.filter((model) => model.device === kind).length;
              return <option key={kind} value={kind}>{kind} ({count})</option>;
            })}
          </select>
        </label>
        {selected && <label>
          {decision ? 'Decision model' : 'Chat model'}
          <select value={selected.id} disabled={props.busy} onChange={(e) => props.onSelect(e.target.value)}>
            {visible.map((model) => (
              <option key={model.id} value={model.id}>
                {[
                  device || showVariants ? model.id : model.alias || model.displayName,
                  model.device, !decision && localChatCapabilityLabel(model.supportsToolCalling),
                  model.runtimeUnavailable ? 'Unavailable' : model.cached ? 'Downloaded'
                    : model.downloadMb ? `${model.downloadMb.toLocaleString()} MB` : 'Not downloaded',
                ].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </label>}
      </div>
      <div className="local-options">
        {!decision && <label className="local-chat-filter">
          <input
            type="checkbox"
            checked={toolsOnly}
            disabled={!hasTools || props.busy}
            onChange={(event) => props.onToolsOnlyChange(event.target.checked)}
          />
          <span>Tool-ready only</span>
        </label>}
        <label className="local-chat-filter">
          <input type="checkbox" checked={showVariants || Boolean(device)} disabled={props.busy || Boolean(device)}
            onChange={(event) => setShowVariants(event.target.checked)} />
          <span>Show all variants</span>
        </label>
        <button className="local-refresh" type="button" onClick={props.onRefresh} disabled={props.busy}>
          Refresh models
        </button>
      </div>

      {selected ? (
        <ModelRequirements model={selected} hardware={props.status.hardware} />
      ) : (
          <p className="local-chat-empty">
            {toolsOnly
              ? 'No models in this view report tool support. Clear Tool-ready only to see more models.'
              : `No ${device} ${decision ? 'Decision' : 'chat'} models in this view.`}
          </p>
      )}

      {download && (
        <div className={`local-chat-download local-chat-download--${download.state}`} role="status">
          <div>
            <strong>{download.state === 'downloading' ? 'Downloading model' : download.message}</strong>
            <span>{download.modelId}</span>
          </div>
          {download.state === 'downloading' && (
            <DownloadProgress key={download.modelId} percent={download.progress}
              totalMb={props.status.models.find(({ id }) => id === download.modelId)?.downloadMb} />
          )}
        </div>
      )}

      <div className="local-chat-actions">
        {selected && !selected.runtimeUnavailable && !selected.cached && download?.state !== 'downloading'
          && !(download?.state === 'error' && download.modelId === selected.id) && (
          <button
            className="primary-button"
            type="button"
            onClick={() => props.onDownload(selected.id)}
            disabled={props.busy}
          >
            Download model · {selected.downloadMb ? downloadSize(selected.downloadMb) : 'Size unavailable'}
          </button>
        )}
        {selected && !selected.runtimeUnavailable && download?.state === 'error' && download.modelId === selected.id && !selected.cached && (
          <button
            className="secondary-button"
            type="button"
            onClick={() => props.onRetryDownload(selected.id)}
            disabled={props.busy}
          >
            Retry download · {selected.downloadMb ? downloadSize(selected.downloadMb) : 'Size unavailable'}
          </button>
        )}
        {download?.state === 'downloading' && (
          <button className="secondary-button" type="button" onClick={props.onCancelDownload}>
            Cancel download
          </button>
        )}
        {selected?.cached && !selected.runtimeUnavailable && selected.id !== props.activeModel && (
          <button className="primary-button" type="button" onClick={() => props.onUse(selected.id)} disabled={props.busy}>
            {props.busy ? 'Starting…' : 'Use this model'}
          </button>
        )}
      </div>
      {props.message && <p role="status">{props.message}</p>}
    </div>
  );
}

function LocalModelControls({ kind, savedModel, onUse, ready, test, onTest }: {
  kind: FoundryLocalModelKind;
  savedModel?: string;
  onUse: (modelId: string, endpoint: string) => void;
  ready: boolean;
  test: SettingsPanelProps['connectionTests']['responses'];
  onTest: () => void;
}) {
  const [status, setStatus] = useState<FoundryLocalChatStatusReply | null>(null);
  const [model, setModel] = useState(savedModel ?? '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [toolsOnly, setToolsOnly] = useState(false);
  const sdk = window.interviewCoach?.foundryLocal;
  const run = async (
    action: () => Promise<FoundryLocalChatStatusReply>,
    failure: string,
    onResult?: (status: FoundryLocalChatStatusReply) => void,
    pending = '',
  ) => {
    setBusy(true);
    setMessage(pending);
    try {
      const result = await action();
      const merged = status && result.models.length <= 1
        ? {
          ...result,
          models: result.models.length === 0 ? status.models
            : status.models.some(({ id }) => id === result.models[0].id)
              ? status.models.map((model) => result.models.find(({ id }) => id === model.id) ?? model)
              : [...status.models, ...result.models],
        }
        : result;
      setStatus(merged);
      onResult?.(merged);
    } catch {
      setMessage(failure);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!sdk || status?.download?.state !== 'downloading') return;
    const timer = window.setInterval(() => {
      void sdk.chatModels(kind).then((result) => {
        setStatus(result);
        if (result.download?.state === 'completed') {
          setMessage('Model download completed. Select Use this model.');
        }
      }, () => setMessage('Download status could not be read.'));
    }, 600);
    return () => window.clearInterval(timer);
  }, [sdk, kind, status?.download?.state]);
  const refresh = () => {
    if (sdk) void run(() => sdk.chatModels(kind), 'The model catalog could not be read. Try again.');
  };
  const saved = status?.models.find((item) => item.id === savedModel);
  return <>
    <div className="local-current">
      <div>
        <strong>{saved ? `${saved.alias || saved.displayName} · ${saved.device ?? 'Unknown hardware'}` :
          savedModel || (ready ? 'Manual connection' : 'No model selected')}</strong>
        {saved && <p>{saved.id}</p>}
        {ready && !test.message && <p>No test result for this selection</p>}
      </div>
      <button className={`${ready || status ? 'secondary-button' : 'primary-button'} local-choose`} type="button" onClick={status ? () => { setStatus(null); setMessage(''); setModel(savedModel ?? ''); } : refresh}
        disabled={busy || !sdk || status?.download?.state === 'downloading'} aria-expanded={Boolean(status)}>
        {status ? 'Close list' : busy ? 'Loading…' : savedModel ? 'Change model' : 'Choose model'}
      </button>
      {ready && <button type="button" className="primary-button" onClick={() => onTest()} disabled={busy || test.pending}>
        {test.pending ? 'Testing…' : kind === 'chat' ? 'Test Setup' : 'Test Decision'}
      </button>}
    </div>
    {test.message && <p role="status" className={`connection-test${test.ok === false ? ' is-error' : ''}`}>{test.message}</p>}
    {!status && message && <p className="connection-test is-error" role="status">{message}</p>}
    {status && sdk && <FoundryLocalChatPicker
      kind={kind}
      activeModel={ready ? savedModel : undefined}
      status={status}
      selectedModel={model}
      toolsOnly={toolsOnly}
      busy={busy}
      message={message}
      onSelect={(id) => { setModel(id); setMessage(''); }}
      onToolsOnlyChange={setToolsOnly}
      onRefresh={refresh}
      onUse={(id) => {
        const runtimeSetup = status.models.find((item) => item.id === id)?.runtimeSetupRequired;
        void run(() => sdk.startChatModel(id, kind),
          'The model could not start. Refresh the list and try again.',
          (result) => {
            setModel(result.selectedModel ?? id);
            onUse(result.selectedModel ?? id, result.endpoint);
            setMessage('');
          }, runtimeSetup ? 'Installing the hardware runtime.' : 'Starting the model.');
      }}
      onDownload={(id) => void run(() => sdk.downloadChatModel(id, kind),
        'The download could not start. Try again.', () => setModel(id))}
      onCancelDownload={() => void run(() => sdk.cancelChatModelDownload(), 'The download could not be stopped.')}
      onRetryDownload={(id) => void run(() => sdk.retryChatModelDownload(id, kind), 'The download could not start. Try again.')}
    />}
  </>;
}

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
  testDisabled = false,
  onTest,
  onSave,
  onRemove,
  children,
}: {
  service: ConnectionService;
  endpoint: string;
  status: ConnectionKeyStatusReply & { endpoint: string };
  pending: boolean;
  testDisabled?: boolean;
  onTest: (draftKey?: string) => void;
  onSave: (service: ConnectionService, endpoint: string, draftKey: string) => Promise<ConnectionKeyResult>;
  onRemove: (service: ConnectionService, endpoint: string) => Promise<ConnectionKeyResult>;
  children?: ReactNode;
}) {
  const [draftKey, setDraftKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const presentation = keyFieldPresentation(endpoint, status, draftKey);
  const configured = presentation.configured;
  const custom = service === 'custom-inference' || service === 'custom-decision';
  const invalidEndpoint = custom && !isCustomEndpoint(endpoint);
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
      <label>
        {custom ? 'Bearer token (optional)' : 'API key'}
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
          {custom && !configured && !statusError ? 'No token saved' : presentation.statusText}
        </span>
        <div>
          <button className="secondary-button" type="button" onClick={save} disabled={busy || invalidEndpoint || !presentation.canSave}>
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
        onClick={() => onTest(presentation.testDraft)}
        disabled={pending || invalidEndpoint || testDisabled}
      >
        {pending ? 'Testing…' : 'Test'}
      </button>
    </>
  );
}

export function CustomEndpointForm({
  kind,
  settings,
  statuses,
  onChange,
  onSave,
  onRemove,
  onCancel,
  onAdded,
}: {
  kind: 'inference' | 'decision';
  settings: ProviderSettings;
  statuses: Record<ConnectionService, ConnectionKeyStatusReply & { endpoint: string }>;
  onChange: (settings: ProviderSettings) => void;
  onSave: (service: ConnectionService, endpoint: string, draftKey: string) => Promise<ConnectionKeyResult>;
  onRemove?: (service: ConnectionService, endpoint: string) => Promise<ConnectionKeyResult>;
  onCancel: () => void;
  onAdded: (endpoint: string) => void;
}) {
  const decision = kind === 'decision';
  const endpointField = decision ? 'customDecisionEndpoint' : 'customEndpoint';
  const displayField = decision ? 'customDecisionDisplayName' : 'customDisplayName';
  const wireField = decision ? 'customDecisionWireApi' : 'customWireApi';
  const modelField = decision ? 'customDecisionDeployment' : 'customDeployment';
  const keyService: ConnectionService = decision ? 'custom-decision' : 'custom-inference';
  const headersService: ConnectionService = decision ? 'custom-decision-headers' : 'custom-inference-headers';
  const [displayName, setDisplayName] = useState(settings[displayField] ?? 'Custom endpoint');
  const [endpoint, setEndpoint] = useState(settings[endpointField] ?? '');
  const [wireApi, setWireApi] = useState<'completions' | 'responses'>(settings[wireField] ?? 'completions');
  const [model, setModel] = useState(settings[modelField] ?? '');
  const [apiKey, setApiKey] = useState('');
  const [headers, setHeaders] = useState('');
  const [headersTouched, setHeadersTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const storedHeaders = statuses[headersService];
  const headersConfigured = storedHeaders.endpoint === endpoint.trim() && storedHeaders.configured;

  const add = async () => {
    const name = displayName.trim();
    const url = endpoint.trim();
    if (!name) {
      setError('Enter a display name.');
      return;
    }
    if (!isCustomEndpoint(url)) {
      setError('Enter a remote HTTPS base URL without credentials, a query, or a fragment.');
      return;
    }
    const headerDraft = headers.trim();
    if (headerDraft) {
      try {
        parseCustomHeaders(headerDraft);
      } catch {
        setError('Enter a JSON object with valid HTTP header names and values.');
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      if (apiKey.trim()) {
        const result = await onSave(keyService, url, apiKey.trim());
        if (!result.ok) {
          setError(connectionErrorCopy(result.error ?? 'store_unavailable'));
          return;
        }
      }
      if (headerDraft) {
        if (Object.keys(parseCustomHeaders(headerDraft)).length) {
          const result = await onSave(headersService, url, headerDraft);
          if (!result.ok) {
            setError(connectionErrorCopy(result.error ?? 'store_unavailable'));
            return;
          }
        } else if (headersTouched && onRemove) {
          const result = await onRemove(headersService, url);
          if (!result.ok) { setError(connectionErrorCopy(result.error ?? 'store_unavailable')); return; }
        }
      }
      onChange(decision ? {
        ...settings,
        decisionProvider: 'custom',
        customDecisionEndpoint: url,
        customDecisionDisplayName: name,
        customDecisionWireApi: wireApi,
        customDecisionDeployment: model.trim(),
      } : {
        ...settings,
        modelProvider: 'custom',
        customEndpoint: url,
        customDisplayName: name,
        customWireApi: wireApi,
        customDeployment: model.trim(),
      });
      onAdded(url);
    } catch {
      setError(connectionErrorCopy('store_unavailable'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="custom-endpoint-backdrop">
      <section className="custom-endpoint-dialog" role="dialog" aria-modal="true" aria-labelledby="custom-endpoint-title">
        <h2 id="custom-endpoint-title">Add Custom endpoint</h2>
        <div className="custom-endpoint-fields">
          <label>
            Display name
            <input
              autoFocus
              value={displayName}
              placeholder="Custom endpoint"
              maxLength={100}
              onChange={(event) => { setDisplayName(event.target.value); setError(''); }}
            />
          </label>
          <label>
            Base URL
            <input
              value={endpoint}
              type="url"
              placeholder="https://api.example.com/v1"
              autoComplete="url"
              onChange={(event) => { setEndpoint(event.target.value); setError(''); }}
            />
            <span className="custom-endpoint-help">
              Include the OpenAI-compatible root, e.g. "https://api.openai.com/v1" or "https://api.together.xyz/v1".
            </span>
          </label>
          <label>
            Wire API
            <select value={wireApi} onChange={(event) => setWireApi(event.target.value as 'completions' | 'responses')}>
              <option value="completions">completions</option>
              <option value="responses">responses</option>
            </select>
            <span className="custom-endpoint-help">
              Pick the wire format this endpoint speaks. Most OpenAI-compatible gateways are Chat Completions.
              OpenAI's own GPT-5 series uses Responses. Per-model overrides can refine this.
            </span>
          </label>
          <label>
            Model name
            <input
              value={model}
              placeholder="Model or deployment name"
              maxLength={128}
              spellCheck={false}
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <label>
            <span>API key <span className="custom-endpoint-optional">(optional)</span></span>
            <input
              type="password"
              value={apiKey}
              placeholder="sk-..."
              maxLength={4096}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <span className="custom-endpoint-help">Leave blank if your endpoint doesn't require auth. Stored in your OS keychain.</span>
          </label>
          <label>
            <span>Custom headers (JSON) <span className="custom-endpoint-optional">(optional)</span></span>
            <input
              value={headers}
              placeholder="{}"
              maxLength={4096}
              spellCheck={false}
              onChange={(event) => { setHeaders(event.target.value); setHeadersTouched(true); setError(''); }}
            />
            <span className="custom-endpoint-help">
              {headersConfigured
                ? 'Custom headers are stored securely for this endpoint.'
                : 'Object of additional HTTP headers, e.g. {"X-Org": "acme"}.'}
            </span>
          </label>
        </div>
        {error && <p className="custom-endpoint-error" role="alert">{error}</p>}
        <footer className="custom-endpoint-footer">
          <button className="custom-endpoint-cancel" type="button" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="custom-endpoint-add" type="button" onClick={add} disabled={busy}>
            {busy ? 'Adding…' : 'Add provider'}
          </button>
        </footer>
      </section>
    </div>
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
  endpointConsent: _endpointConsent,
  onEndpointConsentChange,
  connectionTests,
  speechPreviewMessage,
  onSettingsChange,
  onProviderSettingsChange,
  onUseLocalChatModel,
  onUseLocalDecisionModel,
  localConnectionReady,
  localRestoreError,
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
  const [customEndpointForm, setCustomEndpointForm] = useState<'inference' | 'decision' | null>(null);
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
  const modelProvider = activeModelConnection(providerSettings).provider;
  const decisionProvider = providerSettings.decisionProvider === 'custom' && !isCustomEndpoint(providerSettings.customDecisionEndpoint ?? '')
    ? 'azure' : providerSettings.decisionProvider ?? 'azure';
  const customFields = (role: keyof EndpointConsent) => {
    const decision = role === 'decision';
    const modelField = decision ? 'customDecisionDeployment' : 'customDeployment';
    const model = providerSettings[modelField] ?? '';
    const endpoint = providerSettings[decision ? 'customDecisionEndpoint' : 'customEndpoint'] ?? '';
    const displayName = providerSettings[decision ? 'customDecisionDisplayName' : 'customDisplayName']
      || 'Custom endpoint';
    return <div className="custom-endpoint-selection">
      <p className="connection-note">
        <strong>{displayName}</strong> · <code>{endpoint}</code>
      </p>
      <label>Model name
        <input value={model} maxLength={128} spellCheck={false}
          onChange={event => updateProvider(modelField, event.target.value)} />
      </label>
      <div className="custom-endpoint-selection-actions">
        <button className="secondary-button" type="button" onClick={() => setCustomEndpointForm(role)}>
          Edit provider
        </button>
        <button
          className="secondary-button"
          type="button"
          onClick={() => (decision ? onTestDecision() : onTestResponses())}
          disabled={!model.trim() || connectionTests[decision ? 'decision' : 'responses'].pending}
        >
          Test
        </button>
      </div>
    </div>;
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
                {localModelStatus?.state === 'downloading' && (
                  <div className="local-model-progress">
                    <DownloadProgress percent={localModelStatus.progress} totalMb={localModelStatus.downloadMb} />
                  </div>
                )}
                <div className="local-model-actions">
                  {localModelStatus?.state === 'downloading' ? (
                    <button className="secondary-button" type="button" onClick={onCancelModelDownload}>
                      Cancel download
                    </button>
                  ) : localModelStatus?.state === 'not-downloaded' ? (
                    <button className="secondary-button" type="button" onClick={onDownloadModel}>
                      Download model · {localModelStatus.downloadMb ? downloadSize(localModelStatus.downloadMb) : 'Size unavailable'}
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

            <section className="settings-section" aria-labelledby="model-provider-title">
              <div className="settings-section-heading">
                <h2 id="model-provider-title">Inference</h2>
                <select aria-label="Inference provider" value={modelProvider} onChange={(event) => {
                  onProviderSettingsChange({
                    ...providerSettings, modelProvider: event.target.value as typeof modelProvider,
                  });
                }}>
                  <option value="azure">Azure Foundry</option>
                  <option value="local">Foundry Local</option>
                  {providerSettings.customEndpoint && (
                    <option value="custom">{providerSettings.customDisplayName || 'Custom endpoint'}</option>
                  )}
                </select>
                <button className="secondary-button" type="button"
                  onClick={() => setCustomEndpointForm('inference')}>
                  Add custom endpoint…
                </button>
              </div>
              <div className="connection-row model-settings">
                <p className="connection-note">Setup, Interviewer, and Coach use this model for your next interview.</p>
                {modelProvider === 'custom' ? customFields('inference') : modelProvider === 'azure' ? (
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
                    <label>Endpoint<input value={providerSettings.responsesEndpoint} onChange={(event) => updateProvider('responsesEndpoint', event.target.value)} autoComplete="url" /></label>
                    <label>Deployment<input value={providerSettings.responsesDeployment} onChange={(event) => updateProvider('responsesDeployment', event.target.value)} /></label>
                    <label>Web search<select value={providerSettings.foundrySearch ?? 'foundry'}
                      onChange={(event) => onProviderSettingsChange({ ...providerSettings,
                        foundrySearch: event.target.value === 'duckduckgo' ? 'duckduckgo' : undefined,
                      })}>
                      <option value="foundry">Microsoft Foundry</option>
                      <option value="duckduckgo">DuckDuckGo</option>
                    </select></label>
                    <p className="connection-note">Public search queries go to the selected service. DuckDuckGo does not need a key.</p>
                  </ConnectionKeyControls>
                ) : (
                  <div className="local-chat-provider">
                    {providerSettings.localManaged && !localConnectionReady && (
                      <p role="status">{localRestoreError || 'Starting the saved model…'}</p>
                    )}
                    <LocalModelControls kind="chat" savedModel={providerSettings.localManaged ? providerSettings.localDeployment : undefined}
                      onUse={onUseLocalChatModel} ready={localConnectionReady} test={connectionTests.responses} onTest={onTestResponses} />
                    <label className="local-chat-filter">
                      <input type="checkbox" checked={Boolean(providerSettings.localWebSearch)}
                        onChange={(event) => onProviderSettingsChange({
                          ...providerSettings, localWebSearch: event.target.checked ? true : undefined,
                        })} />
                      Search with DuckDuckGo
                    </label>
                    <p className="connection-note">
                      Models with tools send public searches about the company, role, and interview to DuckDuckGo.
                    </p>
                    <details open={!providerSettings.localManaged && Boolean(providerSettings.localEndpoint)}>
                      <summary>Manual loopback connection</summary>
                      <label>Local endpoint<input value={providerSettings.localEndpoint ?? ''} onChange={(event) => onProviderSettingsChange({
                        ...providerSettings, localManaged: undefined, localEndpoint: event.target.value,
                        localDeployment: providerSettings.localManaged ? '' : providerSettings.localDeployment,
                      })} placeholder="http://127.0.0.1:5272/v1" autoComplete="url" /></label>
                      <label>Local model name<input value={providerSettings.localManaged ? '' : providerSettings.localDeployment ?? ''} onChange={(event) => onProviderSettingsChange({
                        ...providerSettings, localManaged: undefined, localDeployment: event.target.value,
                      })} /></label>
                      <p className="connection-note">Use a model service on this PC. Manual connections use plain chat.</p>
                    </details>
                  </div>
                )}
                {modelProvider !== 'local' && statusTest('responses')}
              </div>
            </section>

            <section className="settings-section" aria-labelledby="decision-provider-title">
              <div className="settings-section-heading">
                <h2 id="decision-provider-title">Decision</h2>
                <select aria-label="Decision provider" value={decisionProvider} onChange={(event) => {
                  onProviderSettingsChange({
                    ...providerSettings, decisionProvider: event.target.value as typeof decisionProvider,
                  });
                }}>
                  <option value="azure">Azure Foundry</option>
                  <option value="local">Foundry Local</option>
                  {providerSettings.customDecisionEndpoint && (
                    <option value="custom">{providerSettings.customDecisionDisplayName || 'Custom endpoint'}</option>
                  )}
                </select>
                <button className="secondary-button" type="button"
                  onClick={() => setCustomEndpointForm('decision')}>
                  Add custom endpoint…
                </button>
              </div>
              <div className="connection-row model-settings">
                <div className="settings-row settings-row--decision-coverage">
                  <p>Check questions, coaching, and answers during practice.</p>
                  <button
                    className="settings-switch"
                    type="button"
                    role="switch"
                    aria-checked={providerSettings.decisionCoverageEnabled}
                    aria-label="Use Decision during practice"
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
                {decisionProvider === 'custom' ? customFields('decision') : decisionProvider === 'azure' ? (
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
                    <label>SystemOne endpoint<input value={providerSettings.decisionEndpoint} onChange={(event) => updateProvider('decisionEndpoint', event.target.value)} autoComplete="url" /></label>
                    <label>Decision deployment<input value={providerSettings.decisionDeployment} onChange={(event) => updateProvider('decisionDeployment', event.target.value)} /></label>
                  </ConnectionKeyControls>
                ) : (
                  <div className="local-chat-provider">
                    <LocalModelControls kind="decision" savedModel={providerSettings.localDecisionModel}
                      onUse={onUseLocalDecisionModel} ready={Boolean(providerSettings.localDecisionModel)}
                      test={connectionTests.decision} onTest={onTestDecision} />
                  </div>
                )}
                {decisionProvider !== 'local' && statusTest('decision')}
              </div>
            </section>

            <section className="settings-section" aria-labelledby="azure-connections-title">
              <div className="settings-section-heading">
                <h2 id="azure-connections-title">Azure connections</h2>
                <span>Saved for the next interview</span>
              </div>
              <p className="connection-note">Tests use synthetic requests.</p>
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
      {customEndpointForm && (
        <CustomEndpointForm
          key={customEndpointForm}
          kind={customEndpointForm}
          settings={providerSettings}
          statuses={connectionKeyStatuses}
          onChange={onProviderSettingsChange}
          onSave={onSaveConnectionKey}
          onRemove={onRemoveConnectionKey}
          onCancel={() => setCustomEndpointForm(null)}
          onAdded={(endpoint) => {
            onEndpointConsentChange(customEndpointForm, endpoint);
            setCustomEndpointForm(null);
          }}
        />
      )}
    </main>
  );
}
