import type { ReactNode } from 'react';
import { validateExternalUrl } from './external-url';

type InlineMarker = {
  index: number;
  number: number;
  length: number;
};

function isEscaped(text: string, index: number) {
  let backslashes = 0;
  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function numberedMarkersOutsideInlineCode(line: string): InlineMarker[] {
  const markers: InlineMarker[] = [];
  let inlineTicks = 0;
  for (let index = 0; index < line.length;) {
    if (line[index] === '`' && !isEscaped(line, index)) {
      let end = index + 1;
      while (line[end] === '`') end += 1;
      const count = end - index;
      if (!inlineTicks) inlineTicks = count;
      else if (count === inlineTicks) inlineTicks = 0;
      index = end;
      continue;
    }
    if (!inlineTicks) {
      const match = /^(\d+)\. /.exec(line.slice(index));
      if (match) {
        markers.push({ index, number: Number(match[1]), length: match[0].length });
        index += match[0].length;
        continue;
      }
    }
    index += 1;
  }
  return markers;
}

function normalizeCollapsedLine(line: string): string[] {
  const markers = numberedMarkersOutsideInlineCode(line);
  const start = markers.find((marker) => marker.number === 1
    && (marker.index === 0 || line.slice(marker.index - 2, marker.index) === ': '));
  if (!start) return [line];

  const sequence = [start];
  let expected = 2;
  for (const marker of markers) {
    if (marker.index <= start.index) continue;
    if (marker.number !== expected || !/\s/.test(line[marker.index - 1] ?? '')) break;
    sequence.push(marker);
    expected += 1;
  }
  if (sequence.length < 2) return [line];

  const prefix = line.slice(0, start.index).trimEnd();
  const items = sequence.map((marker, index) => {
    const end = sequence[index + 1]?.index ?? line.length;
    return `${marker.number}. ${line.slice(marker.index + marker.length, end).trim()}`;
  });
  return [...(prefix ? [prefix] : []), ...items];
}

export function normalizeCollapsedNumberedLists(markdown: string): string {
  const output: string[] = [];
  let fence: { character: string; length: number } | null = null;
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const fenceLine = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      output.push(line);
      if (fenceLine && fenceLine[0] === fence.character
        && fenceLine.length >= fence.length && /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(line)) {
        fence = null;
      }
      continue;
    }
    if (fenceLine) {
      fence = { character: fenceLine[0], length: fenceLine.length };
      output.push(line);
      continue;
    }
    output.push(...normalizeCollapsedLine(line));
  }
  return output.join('\n');
}

function parseInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`+)([\s\S]*?)\1|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\n]+?)\*|_([^_\n]+?)_|(?<!!)\[([^\]\n]+)\]\(([^()\s]+)\)/g;
  let lastIndex = 0;
  let key = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) nodes.push(text.slice(lastIndex, index));
    if (match[1]) {
      nodes.push(<code key={key++}>{match[2]}</code>);
    } else if (match[3] || match[4]) {
      nodes.push(<strong key={key++}>{parseInline(match[3] ?? match[4])}</strong>);
    } else if (match[7]) {
      const href = validateExternalUrl(match[8]);
      nodes.push(href ? <a key={key++} href={href}>{parseInline(match[7])}</a> : match[0]);
    } else {
      nodes.push(<em key={key++}>{parseInline(match[5] ?? match[6])}</em>);
    }
    lastIndex = index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

function isFence(line: string) {
  return /^ {0,3}(?:`{3,}|~{3,})/.test(line);
}

function isBlockStart(line: string) {
  return /^ {0,3}(?:#{1,4}\s|>|[-+*]\s|\d+\.\s)/.test(line) || isFence(line);
}

function parseBlocks(markdown: string): ReactNode[] {
  const lines = normalizeCollapsedNumberedLists(markdown).split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const character = fence[1][0];
      const length = fence[1].length;
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[index]);
        if (closing && closing[1][0] === character && closing[1].length >= length) {
          index += 1;
          break;
        }
        codeLines.push(lines[index]);
        index += 1;
      }
      blocks.push(<pre key={key++}><code>{codeLines.join('\n')}</code></pre>);
      continue;
    }

    const heading = /^ {0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push(<p className="md-heading" key={key++}><strong>{parseInline(heading[2])}</strong></p>);
      index += 1;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^ {0,3}>/.test(lines[index])) {
        quote.push(lines[index].replace(/^ {0,3}>\s?/, ''));
        index += 1;
      }
      blocks.push(<blockquote key={key++}><p>{parseInline(quote.join(' '))}</p></blockquote>);
      continue;
    }

    const listMarker = /^ {0,3}([-+*]|\d+\.)\s+(.+)$/.exec(line);
    if (listMarker) {
      const ordered = /^\d+\.$/.test(listMarker[1]);
      const items: string[] = [];
      while (index < lines.length) {
        const currentMarker = /^ {0,3}([-+*]|\d+\.)\s+(.+)$/.exec(lines[index]);
        if (!currentMarker || /^\d+\.$/.test(currentMarker[1]) !== ordered) break;
        let content = currentMarker[2];
        index += 1;
        while (index < lines.length) {
          if (!lines[index].trim()) {
            const nextMarker = index + 1 < lines.length
              ? /^ {0,3}([-+*]|\d+\.)\s+/.exec(lines[index + 1])
              : null;
            if (nextMarker && /^\d+\.$/.test(nextMarker[1]) === ordered) {
              index += 1;
              break;
            }
            if (index + 1 < lines.length && /^(?: {2,}|\t)\S/.test(lines[index + 1])) {
              content += '\n';
              index += 1;
              continue;
            }
            break;
          }
          if (/^ {0,3}([-+*]|\d+\.)\s+/.test(lines[index])) break;
          if (/^(?: {2,}|\t)\S/.test(lines[index])) {
            content += `\n${lines[index].replace(/^(?: {2,}|\t)/, '')}`;
            index += 1;
            continue;
          }
          break;
        }
        items.push(content);
      }
      blocks.push(
        ordered
          ? <ol
              key={key++}
              start={Number(listMarker[1].slice(0, -1)) === 1
                ? undefined
                : Number(listMarker[1].slice(0, -1))}
            >
              {items.map((item, itemIndex) => <li key={itemIndex}>{parseInline(item)}</li>)}
            </ol>
          : <ul key={key++}>
              {items.map((item, itemIndex) => <li key={itemIndex}>{parseInline(item)}</li>)}
            </ul>,
      );
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    if (paragraph.length) {
      blocks.push(<p key={key++}>{parseInline(paragraph.join(' '))}</p>);
    } else {
      index += 1;
    }
  }
  return blocks;
}

export function MarkdownText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={['markdown-body', className].filter(Boolean).join(' ')}>
      {parseBlocks(text)}
    </div>
  );
}

function stripInlineMarkdown(line: string): string {
  const codeSegments: string[] = [];
  const withCodePlaceholders = line.replace(/(`+)([\s\S]*?)\1/g, (_match, _ticks: string, code: string) => {
    const marker = `\u0000${codeSegments.length}\u0000`;
    codeSegments.push(code);
    return marker;
  });
  const withoutEmphasis = withCodePlaceholders
    .replace(/\*{3}(\S[\s\S]*?\S)\*{3}|_{3}(\S[\s\S]*?\S)_{3}/g, '$1$2')
    .replace(/\*\*(\S[\s\S]*?\S)\*\*|__(\S[\s\S]*?\S)__/g, '$1$2')
    .replace(/(?<!\\)\*(\S(?:[^*\n]*\S)?)\*(?!\*)/g, '$1')
    .replace(/(^|[^\w])_(\S(?:[^_\n]*\S)?)_(?!\w)/g, '$1$2');
  return withoutEmphasis.replace(/\u0000(\d+)\u0000/g, (_match, index: string) =>
    codeSegments[Number(index)] ?? '');
}

export function stripMarkdownForSpeech(markdown: string): string {
  const lines: string[] = [];
  let fence: { character: string; length: number } | null = null;
  for (const line of normalizeCollapsedNumberedLists(markdown).split('\n')) {
    const fenceMarker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (fenceMarker
        && fenceMarker[0] === fence.character
        && fenceMarker.length >= fence.length
        && /^ {0,3}(?:`{3,}|~{3,})\s*$/.test(line)) {
        fence = null;
      } else {
        lines.push(line);
      }
      continue;
    }
    if (fenceMarker) {
      fence = { character: fenceMarker[0], length: fenceMarker.length };
      continue;
    }
    const content = line
      .replace(/^ {0,3}#{1,6}\s+/, '')
      .replace(/[ \t]+#{1,6}[ \t]*$/, '')
      .replace(/^ {0,3}(?:>\s?)+/, '')
      .replace(/^ {0,3}[-+*]\s+/, '')
      .replace(/^ {0,3}\d+\.\s+/, '');
    lines.push(stripInlineMarkdown(content));
  }
  return lines
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

