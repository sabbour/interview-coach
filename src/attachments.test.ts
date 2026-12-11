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

  it('preserves packet text across raw chunk boundaries and reports the eleventh packet', async () => {
    const text = `${' '.repeat(12_000)}Role detail with preserved spaces.`;
    const packet = {
      id: 'packet-source',
      name: 'Role notes.txt',
      text,
      file: new File([text], 'Role notes.txt'),
    };
    const { excerpts } = await buildPacketExcerpts([packet], 24_000);
    expect(groupSetupExcerpts(excerpts)[0].text).toBe(text);
    expect(excerpts[0].text).toBe(' '.repeat(12_000));

    const elevenPackets = Array.from({ length: 11 }, (_, index) => ({
      id: `packet-${index + 1}`,
      name: `Packet ${index + 1}.txt`,
      text: `Role details ${index + 1}.`,
      file: new File([`Role details ${index + 1}.`], `Packet ${index + 1}.txt`),
    }));
    const capped = await buildPacketExcerpts(elevenPackets, 24_000);
    expect(groupSetupExcerpts(capped.excerpts).map(({ name }) => name)).toEqual(
      elevenPackets.slice(0, 10).map(({ name }) => name),
    );
    expect(capped.packetSources[10]).toMatchObject({
      name: 'Packet 11.txt', omission: 'packet_limit', omittedChars: elevenPackets[10].text.length,
    });
  });

  it('lets three packets contribute in order even when the first two could fill the budget', async () => {
    const texts = ['a'.repeat(24_000), 'b'.repeat(24_000), 'Role detail from the third packet.'];
    const files = texts.map((text, index) => new File([text], `Packet ${index + 1}.txt`));
    const { excerpts, packetSources } = await buildPacketExcerpts(await createPackets(files), 24_000);
    const groups = groupSetupExcerpts(excerpts);
    expect(groups.map(({ name }) => name)).toEqual(files.map(({ name }) => name));
    expect(groups[2].text).toBe(texts[2]);
    expect(excerpts.every(({ text }) => text.length <= 12_000)).toBe(true);
    expect(groups.reduce((sum, { text }) => sum + text.length, 0)).toBe(24_000);
    expect(Math.abs(groups[0].text.length - groups[1].text.length)).toBeLessThanOrEqual(1);
    expect(packetSources[0]).toMatchObject({ includedChars: groups[0].text.length, omittedChars: 24_000 - groups[0].text.length });
  });

  it('omits exact duplicate bytes and keeps distinct same-name packets with identical extracted text', async () => {
    const files = [
      new File(['<b>Role notes</b>'], 'notes.html'),
      new File(['<b>Role notes</b>'], 'copy.html'),
      new File(['<i>Role notes</i>'], 'notes.html'),
    ];
    const packets = appendPackets([], await createPackets(files));
    const { excerpts, packetSources } = await buildPacketExcerpts(packets, 24_000);
    expect(excerpts.map(({ name, text }) => [name, text])).toEqual([
      ['notes.html', 'Role notes'], ['notes (2).html', 'Role notes'],
    ]);
    expect(packetSources[1]).toMatchObject({ name: 'copy.html', omittedChars: 10, omission: 'duplicate' });
  });
});
