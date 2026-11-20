import { describe, expect, it, vi } from 'vitest';
import { appendPackets, createPackets, removePacket } from './App';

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
});
