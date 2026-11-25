import type { InterviewSettings } from './attempts';
export { speechRateForRole } from '../desktop/contracts';

export const MAI_VOICE_URI = 'mai-voice-2';

export type VoiceRole = 'interviewer' | 'coach';

export type LocalVoice = {
  voiceURI: string;
  name: string;
  lang: string;
};

export function speechCaptureUnavailableMessage(status: {
  backend?: string;
  state?: string;
  progress?: number | null;
  message?: string;
  ready?: boolean;
} | null) {
  if (status?.ready) return '';
  if (status?.state === 'not-downloaded') {
    return 'The local speech model is not downloaded. Open Settings, download the model, then retry.';
  }
  if (status?.state === 'downloading' || status?.state === 'loading' || status?.state === 'initializing') {
    const progress = typeof status.progress === 'number'
      ? ` (${Math.round(Math.max(0, Math.min(100, status.progress)))}%)`
      : '';
    return `The local speech model is still loading${progress}. Wait for it to finish, then retry.`;
  }
  if (status?.state === 'error' && status.message?.trim()) {
    return `Local speech capture is unavailable: ${status.message.trim()} You can keep typing.`;
  }
  if (status?.backend === 'unavailable') {
    return 'Local speech capture is unavailable on this device. You can keep typing.';
  }
  return 'Local speech capture is not ready. Open Settings to check the local speech model, or keep typing.';
}

export type SpeechCaptureRoute = 'desktop' | 'desktop-not-ready' | 'browser';

// Electron reports browser speech recognition as unavailable, so the desktop app never falls back to it.
export function speechCaptureRoute(isDesktopApp: boolean, ready: boolean | undefined): SpeechCaptureRoute {
  if (!isDesktopApp) return 'browser';
  return ready === true ? 'desktop' : 'desktop-not-ready';
}

export const VOICE_PREVIEW_TEXT: Record<VoiceRole, string> = {
  interviewer: 'Tell me about a project you led.',
  coach: 'Your decision is clear. Add one result to show its impact.',
};

export function voiceURIForRole(settings: InterviewSettings, role: VoiceRole) {
  return role === 'interviewer' ? settings.interviewerVoiceURI : settings.coachVoiceURI;
}

export function setRoleVoiceURI(settings: InterviewSettings, role: VoiceRole, voiceURI: string) {
  return role === 'interviewer'
    ? { ...settings, interviewerVoiceURI: voiceURI }
    : { ...settings, coachVoiceURI: voiceURI };
}

export function resolveLocalVoice(
  voices: readonly LocalVoice[],
  preferredVoiceURI: string,
  role: VoiceRole,
) {
  if (preferredVoiceURI && preferredVoiceURI !== MAI_VOICE_URI) {
    const selected = voices.find(({ voiceURI }) => voiceURI === preferredVoiceURI);
    if (selected) return selected;
  }
  return voices[role === 'coach' ? 1 : 0] ?? voices[0];
}

export function pinVoiceSettings(settings: InterviewSettings, voices: readonly LocalVoice[]) {
  const pin = (role: VoiceRole) => {
    const voiceURI = voiceURIForRole(settings, role);
    return voiceURI === MAI_VOICE_URI
      ? MAI_VOICE_URI
      : resolveLocalVoice(voices, voiceURI, role)?.voiceURI ?? '';
  };
  return {
    ...settings,
    interviewerVoiceURI: pin('interviewer'),
    coachVoiceURI: pin('coach'),
  };
}
