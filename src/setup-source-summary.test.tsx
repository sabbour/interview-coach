import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SetupSourceSummaryRows, finalizePacketSources } from './setup-source-summary';

describe('Setup source summary', () => {
  it('keeps packet names without repeating fetched or unreadable URLs below the reply', () => {
    const markup = renderToStaticMarkup(
      <div>
        <p>Here is your setup plan.</p>
        <SetupSourceSummaryRows sources={{
          readUrls: ['microsoft.com/job'],
          unreadableUrls: ['microsoft.com/missing'],
          packetNames: ['Resume.txt'],
        }} />
      </div>,
    );

    expect(markup.indexOf('Here is your setup plan.')).toBeLessThan(markup.indexOf('Packet: Resume.txt'));
    expect(markup).toContain('Packet: Resume.txt');
    expect(markup).not.toContain('microsoft.com');
    expect(markup).not.toContain('Read ');
    expect(markup).not.toContain('Cannot read ');
  });

  it('shows included and omitted text, duplicate names, and the packet limit', () => {
    const markup = renderToStaticMarkup(<SetupSourceSummaryRows packets={[
      { name: 'Resume.txt', includedChars: 100, omittedChars: 20, extractionTruncated: true },
      { name: 'Copy.txt', includedChars: 0, omittedChars: 120, omission: 'duplicate' },
      { name: 'Extra.txt', includedChars: 0, omittedChars: 30, omission: 'packet_limit' },
    ]} />);
    expect(markup).toContain('Resume.txt — 100 characters used, 20 omitted; file extraction reached its limit');
    expect(markup).toContain('Copy.txt — omitted (duplicate file)');
    expect(markup).toContain('Extra.txt — omitted (10-packet limit)');
  });
  it('ends every packet row with one final status and no queue narration', () => {
    const reading = ['Resume.txt', 'Role.txt', 'Notes.txt', 'Lost.txt'].map((name, index) => ({
      id: `packet-${index + 1}`, name, includedChars: 10, omittedChars: 0, status: 'retrieval' as const,
    }));
    const markup = renderToStaticMarkup(<SetupSourceSummaryRows packets={finalizePacketSources(reading, [
      { id: 'packet-1', name: 'Resume.txt', status: 'analyzed', reason: '' },
      { id: 'packet-2', name: 'Role.txt', status: 'analyzed', reason: '' },
      { id: 'packet-3', name: 'Notes.txt', status: 'timed_out', reason: 'Packet analysis timed out.' },
    ])} />);
    expect(markup).toContain('Resume.txt — analyzed');
    expect(markup).toContain('Role.txt — analyzed');
    expect(markup).toContain('Notes.txt — timed out: Packet analysis timed out.');
    expect(markup).toContain('Lost.txt — failed');
    expect(markup).not.toMatch(/queued|reading|packet worker/i);
  });
});