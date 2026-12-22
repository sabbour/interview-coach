import { mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DESKTOP_APP_NAME,
  isDesktopSmokeRun,
  resolveDesktopLogsDirectory,
  resolveDesktopPackageFamilyName,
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

  it('reads the package family from the full-trust Windows executable path', () => {
    expect(resolveDesktopPackageFamilyName(
      String.raw`C:\Program Files\WindowsApps\InterviewCoach.App_0.2.11.0_x64__z0tvgrqshtgey\app\Interview Coach.exe`,
    )).toBe('InterviewCoach.App_z0tvgrqshtgey');
    expect(resolveDesktopPackageFamilyName(String.raw`C:\Source\Interview Coach.exe`)).toBeNull();
  });

  it('uses the physical redirected AppX path for packaged Windows logs', () => {
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: true,
      userDataPath: String.raw`C:\Packages\InterviewCoach.App\LocalState`,
      executablePath: String.raw`C:\Program Files\WindowsApps\InterviewCoach.App_0.2.11.0_x64__abc123\app\Interview Coach.exe`,
      localAppDataPath: String.raw`C:\Users\candidate\AppData\Local`,
    })).toBe(
      String.raw`C:\Users\candidate\AppData\Local\Packages\InterviewCoach.App_abc123\LocalCache\Roaming\Interview Coach\logs`,
    );
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: true,
      userDataPath: String.raw`C:\Packages\InterviewCoach.App\LocalState`,
      executablePath: String.raw`C:\Source\Interview Coach.exe`,
      localAppDataPath: '',
    })).toBe(String.raw`C:\Packages\InterviewCoach.App\LocalState\logs`);
  });

  it('keeps source and smoke logs in the active profile', () => {
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: false,
      userDataPath: String.raw`C:\profile`,
    })).toBe(String.raw`C:\profile\logs`);
    expect(resolveDesktopLogsDirectory({
      platform: 'win32',
      packaged: true,
      userDataPath: String.raw`C:\smoke-profile`,
      smokeRun: true,
    })).toBe(String.raw`C:\smoke-profile\logs`);
  });
});
