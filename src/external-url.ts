export function validateExternalUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password
      || /[\u0000-\u001f\u007f]/.test(value)) return null;
    return url.href;
  } catch {
    return null;
  }
}
