// @vitest-environment happy-dom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSession, DEFAULT_SETTINGS } from './attempts';
import { InterviewExportActions } from './InterviewExportActions';

let root: Root | null = null;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  delete window.interviewCoach;
  document.body.innerHTML = '';
  delete (document as Partial<Document>).execCommand;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function session() {
  return createSession('private brief', 'Software Engineer', 'Technical interview', [], DEFAULT_SETTINGS);
}

it('uses the native desktop clipboard before browser APIs', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const browserWriteText = vi.fn().mockResolvedValue(undefined);
  window.interviewCoach = { clipboard: { writeText } } as any;
  vi.stubGlobal('navigator', { clipboard: { writeText: browserWriteText } });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const copy = [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());

  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText.mock.calls[0][0]).toContain('Act as the interviewer and coach for this role.');
  expect(browserWriteText).not.toHaveBeenCalled();
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Markdown copied.');
});

it('copies the generated Markdown and reports the result', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const copy = [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());

  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText.mock.calls[0][0]).toContain('Act as the interviewer and coach for this role.');
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Markdown copied.');
});

it('falls back to the browser clipboard when native desktop copy fails', async () => {
  const desktopWriteText = vi.fn().mockRejectedValue(new Error('native unavailable'));
  const browserWriteText = vi.fn().mockResolvedValue(undefined);
  window.interviewCoach = { clipboard: { writeText: desktopWriteText } } as any;
  vi.stubGlobal('navigator', { clipboard: { writeText: browserWriteText } });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const copy = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());

  expect(desktopWriteText).toHaveBeenCalledTimes(1);
  expect(browserWriteText).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Markdown copied.');
});

it('uses the legacy copy command when modern clipboard APIs fail', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
  const execCommand = vi.fn().mockReturnValue(true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const copy = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());

  expect(execCommand).toHaveBeenCalledWith('copy');
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Markdown copied.');
  expect(host.querySelector('textarea')).toBeNull();
});

it('downloads the same Markdown that Copy places on the clipboard', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:interview-plan');
  const revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const save = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Save Markdown')!;
  const copy = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());
  await act(async () => save.click());

  expect(createObjectURL).toHaveBeenCalledTimes(1);
  expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
  expect(writeText).toHaveBeenCalledWith(await createObjectURL.mock.calls[0][0].text());
  expect(click).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Markdown download started.');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:interview-plan');
});

it('reports clipboard failure and exposes manual selection instead of false success', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn().mockReturnValue(false) });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const copy = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());

  expect(host.querySelector('[role="status"]')?.textContent)
    .toBe('Copy failed. Select the Markdown below and copy it manually, or use Save Markdown.');
  const textarea = host.querySelector<HTMLTextAreaElement>('textarea');
  expect(textarea).not.toBeNull();
  expect(textarea?.value).toContain('Act as the interviewer and coach for this role.');
  expect(textarea?.readOnly).toBe(true);
});
