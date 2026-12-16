import { expect, it } from 'vitest';
import packageJson from '../package.json' with { type: 'json' };

it('brands the Windows executable without signing it during packaging', () => {
  expect(packageJson.build.win.icon).toBe('assets/app.ico');
  expect(packageJson.build.win).not.toHaveProperty('signAndEditExecutable');
  expect(packageJson.build.win.signExecutable).toBe(false);
});
