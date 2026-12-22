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
  document.body.innerHTML = '';
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function session() {
  return createSession('private brief', 'Software Engineer', 'Technical interview', [], DEFAULT_SETTINGS);
}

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
  expect(writeText.mock.calls[0][0]).toContain('# Interview Plan');
  expect(container.querySelector('[role="status"]')?.textContent).toBe('Markdown copied.');
});

it('starts a Markdown download without logging the body', async () => {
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
  await act(async () => save.click());

  expect(createObjectURL).toHaveBeenCalledTimes(1);
  expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
  expect(click).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Markdown download started.');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:interview-plan');
});

it('reports clipboard failure instead of false success', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InterviewExportActions, { session: session() })));

  const copy = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Copy Markdown')!;
  await act(async () => copy.click());

  expect(host.querySelector('[role="status"]')?.textContent).toBe('Copy failed. Use Save Markdown instead.');
});
