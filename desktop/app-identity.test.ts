import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_APP_NAME,
  isDesktopSmokeRun,
  resolveDesktopLogsDirectory,
  resolveSmokeUserDataPath,
} from './app-identity';

const profiles: string[] = [];

afterEach(() => {
  for (const profile of profiles.splice(0)) rmSync(profile, { recursive: true, force: true });
});

describe('desktop app identity', () => {
  it('uses the product name as the Electron app name', () => {
    expect(DESKTOP_APP_NAME).toBe('Interview Coach');
  });

  it('creates a new temporary profile for each smoke run', () => {
    const first = resolveSmokeUserDataPath(['--smoke']);
    const second = resolveSmokeUserDataPath(['--foundry-smoke']);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    profiles.push(first!, second!);
    expect(first).not.toBe(second);
    expect(statSync(first!).isDirectory()).toBe(true);
    expect(statSync(second!).isDirectory()).toBe(true);
    expect(path.dirname(first!)).toBe(os.tmpdir());
  });

  it('uses an explicit profile only for its matching smoke mode', () => {
    const tempDirectory = mkdtempSync(path.join(os.tmpdir(), 'interview-coach-profile-test-'));
    profiles.push(tempDirectory);
    expect(resolveSmokeUserDataPath([
      '--smoke', '--setup-chat-smoke', '--setup-chat-profile=custom-profile',
    ], tempDirectory)).toBe(path.resolve('custom-profile'));
    expect(resolveSmokeUserDataPath([
      '--foundry-smoke', '--setup-chat-profile=ignored-profile',
    ], tempDirectory)).not.toContain('ignored-profile');
  });

  it('does not create a profile for normal app runs', () => {
    expect(isDesktopSmokeRun([])).toBe(false);
    expect(resolveSmokeUserDataPath([])).toBeNull();
  });

  it('uses the roaming AppData profile for packaged Windows logs', () => {
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: true,
      userDataPath: String.raw`C:\Packages\InterviewCoach.App\LocalState`,
      userProfilePath: String.raw`C:\Users\candidate`,
    })).toBe(String.raw`C:\Users\candidate\AppData\Roaming\Interview Coach\logs`);
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: true,
      userDataPath: String.raw`C:\Packages\InterviewCoach.App\LocalState`,
      userProfilePath: '',
    })).toBe(path.join(os.homedir(), 'AppData', 'Roaming', DESKTOP_APP_NAME, 'logs'));
  });

  it('keeps source and smoke logs in the active profile', () => {
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: false,
      userDataPath: String.raw`C:\profile`,
      userProfilePath: String.raw`C:\Users\candidate`,
    })).toBe(String.raw`C:\profile\logs`);
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: true,
      userDataPath: String.raw`C:\smoke-profile`,
      userProfilePath: String.raw`C:\Users\candidate`,
      smokeRun: true,
    })).toBe(String.raw`C:\smoke-profile\logs`);
  });
});
