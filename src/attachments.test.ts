import { describe, expect, it, vi } from 'vitest';
import { appendPackets, buildPacketExcerpts, createPackets, removePacket } from './App';
import { groupSetupExcerpts } from '../desktop/setup-chat';

describe('packet attachments', () => {
  it('keeps mixed selections, appends later files, and removes only one attachment', async () => {
    const pdf = new File([], 'brief.pdf');
    const text = new File(['role details'], 'notes.md');
    const laterPdf = new File([], 'later.pdf');
    const readPdf = vi.spyOn(pdf, 'text');

    const selected = await createPackets([pdf, text]);
    expect(selected.map(({ name }) => name)).toEqual(['brief.pdf', 'notes.md']);
    expect(selected[0]).toMatchObject({ text: '', file: pdf });
    expect(selected[1]).toMatchObject({ text: 'role details', file: text });
    expect(readPdf).not.toHaveBeenCalled();

    const all = appendPackets(selected, await createPackets([laterPdf]));
    const remaining = removePacket(all, 1);
    expect(remaining.map(({ name }) => name)).toEqual(['brief.pdf', 'later.pdf']);
    expect(remaining.map(({ file }) => file)).toEqual([pdf, laterPdf]);
  });

  it('preserves packet text across raw chunk boundaries and emits at most ten packets', () => {
    const text = `${' '.repeat(12_000)}Role detail with preserved spaces.`;
    const packet = {
      id: 'packet-source',
      name: 'Role notes.txt',
      text,
      file: new File([], 'Role notes.txt'),
    };
    const excerpts = buildPacketExcerpts([packet], 24_000);
    expect(groupSetupExcerpts(excerpts)[0].text).toBe(text);
    expect(excerpts[0].text).toBe(' '.repeat(12_000));

    const elevenPackets = Array.from({ length: 11 }, (_, index) => ({
      id: `packet-${index + 1}`,
      name: `Packet ${index + 1}.txt`,
      text: `Role details ${index + 1}.`,
      file: new File([], `Packet ${index + 1}.txt`),
    }));
    const capped = groupSetupExcerpts(buildPacketExcerpts(elevenPackets, 24_000));
    expect(capped).toHaveLength(10);
    expect(capped.map(({ id }) => id)).not.toContain('packet-11');
  });
});
