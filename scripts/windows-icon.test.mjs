import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { iconFileItemBytes, iconItemBytesMatch } from './windows-icon.mjs';

it('compares generated icon items exactly', async () => {
  const expected = iconFileItemBytes(await readFile('assets/app.ico'));
  expect(iconItemBytesMatch(expected, expected)).toBe(true);

  const replaced = expected.map((item) => Buffer.from(item));
  replaced[0][0] ^= 0xff;
  expect(iconItemBytesMatch(replaced, expected)).toBe(false);
  expect(iconItemBytesMatch(expected.slice(1), expected)).toBe(false);
});
