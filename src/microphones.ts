export type MicrophoneChoice = {
  deviceId: string;
  label: string;
};

export function microphoneChoices(devices: readonly MediaDeviceInfo[]): MicrophoneChoice[] {
  const choices = devices
    .filter((device) => device.kind === 'audioinput'
      && device.deviceId !== ''
      && device.deviceId !== 'default'
      && device.deviceId !== 'communications')
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label.trim() || `Microphone ${index + 1}`,
    }));
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  return choices.sort((left, right) =>
    collator.compare(left.label, right.label)
      || left.deviceId.localeCompare(right.deviceId));
}

export function selectedMicrophoneMissing(
  selectedDeviceId: string,
  devicesLoaded: boolean,
  devices: readonly MicrophoneChoice[],
) {
  return Boolean(selectedDeviceId)
    && devicesLoaded
    && !devices.some((device) => device.deviceId === selectedDeviceId);
}

export function microphoneAudioConstraints(deviceId: string): MediaTrackConstraints {
  return {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  };
}

export function microphoneStartErrorMessage(error: unknown) {
  const name = error && typeof error === 'object' && 'name' in error
    ? String((error as { name?: unknown }).name)
    : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Windows blocked microphone access. Open Windows Settings > Privacy & security > Microphone, allow microphone access, then retry.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'The selected microphone is unavailable. Choose another microphone in Settings, then retry.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The microphone could not be opened. Close another app that is using it, then retry.';
  }
  return 'The microphone could not start. Check the selected microphone, then retry.';
}
