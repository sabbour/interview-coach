import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

function itemBytes(item) {
  return Buffer.from(item.isIcon() ? item.generate() : item.bin);
}

export function iconFileItemBytes(iconBuffer) {
  return Data.IconFile.from(iconBuffer).icons.map(({ data }) => itemBytes(data));
}

export function executableIconItemBytes(executableBuffer) {
  const executable = NtExecutable.from(executableBuffer, { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);
  const primaryGroup = Resource.IconGroupEntry.fromEntries(resources.entries)
    .find(({ id }) => id === 1);
  if (!primaryGroup) return [];
  return primaryGroup.getIconItemsFromEntries(resources.entries).map(itemBytes);
}

export function iconItemBytesMatch(actual, expected) {
  return actual.length === expected.length
    && actual.every((item, index) => item.equals(expected[index]));
}

export function assertExecutableUsesIcon(executableBuffer, iconBuffer, label) {
  const actual = executableIconItemBytes(executableBuffer);
  const expected = iconFileItemBytes(iconBuffer);
  if (!iconItemBytesMatch(actual, expected)) {
    throw new Error(
      `${label} embedded executable icon does not exactly match assets/app.ico.`,
    );
  }
}
