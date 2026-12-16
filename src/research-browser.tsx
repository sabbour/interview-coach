import { useEffect, useRef } from 'react';
import type { ResearchBrowserStatus } from '../desktop/browser-page-reader';
import { Icon } from './ui';

// Matches RESEARCH_BROWSER_VIEWPORT in desktop/browser-page-reader.ts and styles.css.
const RESEARCH_BROWSER_VIEWPORT = { width: 412, height: 800 } as const;

const stateLabels: Record<ResearchBrowserStatus['state'], string> = {
  loading: 'Opening source',
  reading: 'Reading source',
  complete: 'Source open',
  partial: 'Partial read',
  error: 'Source unavailable',
};

function displayUrl(raw: string) {
  try {
    const url = new URL(raw);
    return `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return raw;
  }
}

export function ResearchBrowserPanel({
  status,
  visible,
  onDismiss,
}: {
  status: ResearchBrowserStatus;
  visible: boolean;
  onDismiss: () => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const close = () => {
    void window.interviewCoach?.researchBrowser.close({ readId: status.readId }).catch(() => {});
    onDismiss();
  };

  // The page view keeps its last page after the read ends. Bounds follow only the window
  // layout, never page or status events, so the view never changes size.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !window.interviewCoach) return;
    let frame = 0;
    const sendBounds = () => {
      const rect = viewport.getBoundingClientRect();
      const insideViewport = rect.bottom > 0 && rect.top < window.innerHeight
        && rect.right > 0 && rect.left < window.innerWidth;
      void window.interviewCoach!.researchBrowser.setBounds({
        readId: status.readId,
        x: rect.left,
        y: rect.top,
        width: RESEARCH_BROWSER_VIEWPORT.width,
        height: RESEARCH_BROWSER_VIEWPORT.height,
        visible: visible && insideViewport,
      }).catch(() => {});
    };
    const scheduleBounds = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sendBounds);
    };
    sendBounds();
    window.addEventListener('resize', scheduleBounds);
    window.addEventListener('scroll', scheduleBounds, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('resize', scheduleBounds);
      window.removeEventListener('scroll', scheduleBounds, true);
      void window.interviewCoach?.researchBrowser.setBounds({
        readId: status.readId,
        x: 0,
        y: 0,
        width: RESEARCH_BROWSER_VIEWPORT.width,
        height: RESEARCH_BROWSER_VIEWPORT.height,
        visible: false,
      }).catch(() => {});
    };
  }, [status.readId, visible]);

  const note = status.state === 'error'
    ? `Could not read this page (${status.reason || 'fetch_failed'}).`
    : status.state === 'partial'
      ? 'The page kept changing. Research uses the text read in time.'
      : '';

  return (
    <aside className={`research-browser research-browser--${status.state}`} aria-label="Research source">
      <header className="research-browser__header">
        <div className="research-browser__meta">
          <span
            className={`research-browser__state research-browser__state--${status.state}`}
            role={status.state === 'error' ? 'alert' : 'status'}
            title={note || undefined}
          >
            {status.progress === 'indeterminate' && <span className="research-browser__spinner" aria-hidden="true" />}
            {stateLabels[status.state]}
            {note && <span className="sr-only">. {note}</span>}
          </span>
          <strong title={status.title}>{status.title || 'Public source'}</strong>
          <span title={status.url}>{displayUrl(status.url)}</span>
        </div>
        <button className="icon-button" type="button" aria-label="Close research browser" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="research-browser__viewport" ref={viewportRef} />
    </aside>
  );
}