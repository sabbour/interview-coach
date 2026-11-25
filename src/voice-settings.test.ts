import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './attempts';
import {
  MAI_VOICE_URI,
  pinVoiceSettings,
  resolveLocalVoice,
  speechCaptureRoute,
  speechCaptureUnavailableMessage,
  speechRateForRole,
  voiceURIForRole,
  type LocalVoice,
} from './voice-settings';

const voices: LocalVoice[] = [
  { voiceURI: 'local-one', name: 'Local One', lang: 'en-US' },
  { voiceURI: 'local-two', name: 'Local Two', lang: 'en-US' },
];

describe('role voice settings', () => {
  it('pins different installed voices for the two default roles', () => {
    const pinned = pinVoiceSettings(DEFAULT_SETTINGS, voices);

    expect(pinned.interviewerVoiceURI).toBe('local-one');
    expect(pinned.coachVoiceURI).toBe('local-two');
  });

  it('uses the only installed voice for both roles', () => {
    const pinned = pinVoiceSettings(DEFAULT_SETTINGS, voices.slice(0, 1));

    expect(pinned.interviewerVoiceURI).toBe('local-one');
    expect(pinned.coachVoiceURI).toBe('local-one');
  });

  it('keeps explicit role selections and the MAI option', () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      interviewerVoiceURI: MAI_VOICE_URI,
      coachVoiceURI: 'local-two',
    };

    expect(pinVoiceSettings(settings, voices)).toEqual(settings);
    expect(voiceURIForRole(settings, 'interviewer')).toBe(MAI_VOICE_URI);
    expect(voiceURIForRole(settings, 'coach')).toBe('local-two');
  });

  it('falls back to another role voice when a saved local voice is unavailable', () => {
    expect(resolveLocalVoice(voices, 'missing', 'coach')?.voiceURI).toBe('local-two');
  });

  it('uses normal Coach speech speed without changing the interviewer rate', () => {
    expect(speechRateForRole('coach')).toBe(1);
    expect(speechRateForRole('interviewer')).toBe(1);
  });

  it('explains each local speech readiness blocker', () => {
    expect(speechCaptureUnavailableMessage({ ready: true })).toBe('');
    expect(speechCaptureUnavailableMessage({ state: 'not-downloaded' }))
      .toContain('download the model');
    expect(speechCaptureUnavailableMessage({ state: 'downloading', progress: 42 }))
      .toContain('(42%)');
    expect(speechCaptureUnavailableMessage({ state: 'error', message: 'Model load failed.' }))
      .toContain('Model load failed.');
  });

  it('keeps the desktop app on local capture when the model is not ready', () => {
    expect(speechCaptureRoute(true, true)).toBe('desktop');
    expect(speechCaptureRoute(true, false)).toBe('desktop-not-ready');
    expect(speechCaptureRoute(true, undefined)).toBe('desktop-not-ready');
    expect(speechCaptureRoute(false, true)).toBe('browser');
  });
});
