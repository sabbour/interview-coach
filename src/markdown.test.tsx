import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownText, normalizeCollapsedNumberedLists, stripMarkdownForSpeech } from './markdown';

describe('MarkdownText', () => {
  it('links only credential-free HTTPS destinations and keeps code literal', () => {
    const markup = renderToStaticMarkup(<MarkdownText text={
      '[Job](https://example.com/job) [Private](https://user:pass@example.com) [Local](file:///note) `[Code](https://example.com)`'
    } />);
    expect(markup.match(/<a /g)).toHaveLength(1);
    expect(markup).toContain('<a href="https://example.com/job">Job</a>');
    expect(markup).toContain('<code>[Code](https://example.com)</code>');
  });
  it('renders supported blocks and inline styles without creating raw HTML', () => {
    const markup = renderToStaticMarkup(
      <MarkdownText text={[
        '## A short heading',
        '',
        'A **bold** and *italic* paragraph with `inline code`.',
        '',
        '1. First item',
        '   continued on a second line',
        '2. Second item',
        '',
        '- Plain item',
        '  continued in the list',
        '- Another item',
        '',
        '> A quoted line.',
        '',
        'Raw <img src=x onerror=alert(1)> stays text.',
        '',
        '```ts',
        'const value = "<strong>text</strong>";',
      ].join('\n')} />,
    );

    expect(markup).toContain('<p class="md-heading"><strong>A short heading</strong></p>');
    expect(markup).toContain('<strong>bold</strong>');
    expect(markup).toContain('<em>italic</em>');
    expect(markup).toContain('<code>inline code</code>');
    expect(markup).toContain('<ol>');
    expect(markup).toContain('First item\ncontinued on a second line');
    expect(markup).toContain('<li>Second item</li>');
    expect(markup).toContain('<ul>');
    expect(markup).toContain('Plain item\ncontinued in the list');
    expect(markup).toContain('<blockquote>');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('<pre><code>const value = &quot;&lt;strong&gt;text&lt;/strong&gt;&quot;;');
    expect(markup).not.toContain('<strong>text</strong>');
  });

  it('treats indented ordered markers as siblings and preserves a non-one start', () => {
    const markup = renderToStaticMarkup(
      <MarkdownText text={'1. First item\n  2. Second item\n\nLater steps:\n\n9. Ninth item\n10. Tenth item'} />,
    );

    expect(markup).toContain('<ol><li>First item</li><li>Second item</li></ol>');
    expect(markup).toContain('<ol start="9"><li>Ninth item</li><li>Tenth item</li></ol>');
    expect(markup).not.toContain('First item\n2. Second item');
  });

  it('normalizes only collapsed sequential lists outside inline and fenced code', () => {
    const source = [
      '1. First item 2. Second item 3. Third item',
      'Steps: 1. Alpha 2. Beta',
      'Version 1.2 and date 2026-11-23.',
      'Inline `1. literal 2. literal` stays inline.',
      '```text',
      '1. literal 2. literal',
      '```',
    ].join('\n');

    expect(normalizeCollapsedNumberedLists(source)).toBe([
      '1. First item',
      '2. Second item',
      '3. Third item',
      'Steps:',
      '1. Alpha',
      '2. Beta',
      'Version 1.2 and date 2026-11-23.',
      'Inline `1. literal 2. literal` stays inline.',
      '```text',
      '1. literal 2. literal',
      '```',
    ].join('\n'));
  });

  it('removes Markdown syntax for speech and preserves content punctuation', () => {
    expect(stripMarkdownForSpeech(
      '## Clear point\n\n**Bold value.** Then use `answerGuide`:\n1. Give context. 2. State the result.\n\nC++ is 2.5 ms, 40%, and don\'t pause.',
    )).toBe('Clear point Bold value. Then use answerGuide: Give context. State the result. C++ is 2.5 ms, 40%, and don\'t pause.');
    expect(stripMarkdownForSpeech([
      '### Summary',
      '> *Keep 40% of the C++ changes; it takes 2.5 ms.*',
      '- Don\'t remove `foo_bar`.',
      '```text',
      'Add 3.0 ms + 5%.',
      '```',
    ].join('\n'))).toBe(
      'Summary Keep 40% of the C++ changes; it takes 2.5 ms. Don\'t remove foo_bar. Add 3.0 ms + 5%.',
    );
  });
});
