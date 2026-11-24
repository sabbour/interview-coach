import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SetupSourceSummaryRows } from './setup-source-summary';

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
});
