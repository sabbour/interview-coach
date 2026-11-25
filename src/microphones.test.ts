import { describe, expect, it } from 'vitest';
import {
  microphoneAudioConstraints,
  microphoneChoices,
  microphoneDisabledReason,
  microphoneStartErrorMessage,
  selectedMicrophoneMissing,
} from './microphones';

function device(deviceId: string, label: string, kind: MediaDeviceKind = 'audioinput') {
  return {
    deviceId,
    groupId: '',
    kind,
    label,
    toJSON: () => ({}),
  } as MediaDeviceInfo;
}

describe('microphone preferences and errors', () => {
  const enabledMicrophoneState = {
    coachRequestPending: false,
    assessmentPending: false,
    capturePending: false,
    answerSubmitted: false,
    selectedDeviceMissing: false,
    microphoneAvailable: true,
    captureReady: true,
    listening: false,
    unavailableReason: '',
  };

  it('lists audio inputs with readable fallback labels before permission', () => {
    expect(microphoneChoices([
      device('', ''),
      device('default', 'Default microphone'),
      device('communications', 'Communications'),
      device('desk-1', 'Zulu microphone'),
      device('usb-2', ''),
      device('usb-3', 'Alpha microphone'),
      device('camera-1', 'Camera', 'videoinput'),
    ])).toEqual([
      { deviceId: 'usb-3', label: 'Alpha microphone' },
      { deviceId: 'usb-2', label: 'Microphone 2' },
      { deviceId: 'desk-1', label: 'Zulu microphone' },
    ]);
  });

  it('sorts fallback microphone labels by numeric order', () => {
    expect(microphoneChoices([
      device('ten', ''),
      device('two', ''),
      device('labeled', 'Built-in array'),
    ].map((item, index) => index === 0
      ? { ...item, label: 'Microphone 10' }
      : index === 1 ? { ...item, label: 'Microphone 2' } : item) as MediaDeviceInfo[]))
      .toEqual([
        { deviceId: 'labeled', label: 'Built-in array' },
        { deviceId: 'two', label: 'Microphone 2' },
        { deviceId: 'ten', label: 'Microphone 10' },
    ]);
  });

  it('keeps a missing selection explicit', () => {
    const choices = [{ deviceId: 'desk-1', label: 'Desk microphone' }];
    expect(selectedMicrophoneMissing('', true, choices)).toBe(false);
    expect(selectedMicrophoneMissing('usb-2', false, choices)).toBe(false);
    expect(selectedMicrophoneMissing('usb-2', true, choices)).toBe(true);
  });

  it('uses an exact selected device constraint and omits it for system default', () => {
    expect(microphoneAudioConstraints('')).not.toHaveProperty('deviceId');
    expect(microphoneAudioConstraints('usb-2')).toMatchObject({
      channelCount: 1,
      deviceId: { exact: 'usb-2' },
    });
  });

  it('separates Windows denial from missing and busy devices', () => {
    expect(microphoneStartErrorMessage({ name: 'NotAllowedError' }))
      .toContain('Windows Settings > Privacy & security > Microphone');
    expect(microphoneStartErrorMessage({ name: 'OverconstrainedError' }))
      .toContain('selected microphone is unavailable');
    expect(microphoneStartErrorMessage({ name: 'NotReadableError' }))
      .toContain('another app');
  });

  it('explains why the interview microphone is disabled and leaves stop usable', () => {
    expect(microphoneDisabledReason({
      ...enabledMicrophoneState,
      selectedDeviceMissing: true,
    })).toContain('selected microphone is unavailable');
    expect(microphoneDisabledReason({
      ...enabledMicrophoneState,
      microphoneAvailable: false,
      captureReady: false,
      unavailableReason: 'Local English recognition is unavailable. Type your answer below.',
    })).toBe('Local English recognition is unavailable. Type your answer below.');
    expect(microphoneDisabledReason({
      ...enabledMicrophoneState,
      selectedDeviceMissing: true,
      listening: true,
    })).toBeNull();
    expect(microphoneDisabledReason(enabledMicrophoneState)).toBeNull();
  });

  it('reports the active operation that blocks microphone capture', () => {
    expect(microphoneDisabledReason({
      ...enabledMicrophoneState,
      coachRequestPending: true,
    })).toContain('Coach is replying');
    expect(microphoneDisabledReason({
      ...enabledMicrophoneState,
      assessmentPending: true,
    })).toContain('being assessed');
    expect(microphoneDisabledReason({
      ...enabledMicrophoneState,
      capturePending: true,
    })).toContain('starting or stopping');
  });
});
