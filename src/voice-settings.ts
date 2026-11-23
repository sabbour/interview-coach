import type { InterviewSettings } from './attempts';

export const MAI_VOICE_URI = 'mai-voice-2';

export type VoiceRole = 'interviewer' | 'coach';

export type LocalVoice = {
  voiceURI: string;
  name: string;
  lang: string;
};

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
