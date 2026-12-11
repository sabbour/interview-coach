import { useEffect, useRef, useState } from 'react';
import type { ResearchBrowserStatus } from '../desktop/browser-page-reader';
import { Icon } from './ui';

const stateLabels: Record<ResearchBrowserStatus['state'], string> = {
  loading: 'Opening source',
  reading: 'Reading source',
  complete: 'Source read',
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
  const [active, setActive] = useState(status.state === 'loading' || status.state === 'reading');
  const close = () => {
    if (active && window.interviewCoach) {
      void window.interviewCoach.researchBrowser.close({ readId: status.readId }).catch(() => {});
    }
    setActive(false);
    onDismiss();
  };

  useEffect(() => {
    setActive(status.state === 'loading' || status.state === 'reading');
  }, [status.state]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !window.interviewCoach) return;
    const sendBounds = () => {
      if (!active) return;
      const rect = viewport.getBoundingClientRect();
      void window.interviewCoach!.researchBrowser.setBounds({
        readId: status.readId,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        visible,
      }).catch(() => {});
    };
    sendBounds();
    const observer = new ResizeObserver(sendBounds);
    observer.observe(viewport);
    window.addEventListener('resize', sendBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', sendBounds);
      if (active) {
        void window.interviewCoach?.researchBrowser.setBounds({
          readId: status.readId,
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          visible: false,
        }).catch(() => {});
      }
    };
  }, [active, status.readId, visible]);

  return (
    <aside className={`research-browser research-browser--${status.state}`} aria-label="Research source">
      <header className="research-browser__header">
        <div className="research-browser__meta">
          <span className="research-browser__state">
            {status.progress === 'indeterminate' && <span className="research-browser__spinner" aria-hidden="true" />}
            {stateLabels[status.state]}
          </span>
          <strong title={status.title}>{status.title || 'Public source'}</strong>
          <span title={status.url}>{displayUrl(status.url)}</span>
        </div>
        <button className="icon-button" type="button" aria-label="Close research browser" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="research-browser__viewport" ref={viewportRef}>
        {!active && (
          <div className={`research-browser__message research-browser__message--${status.state}`} role={status.state === 'error' ? 'alert' : 'status'}>
            {status.state === 'complete' && 'The source text is ready for research.'}
            {status.state === 'partial' && 'The source was still changing. Research will use the text read before the deadline.'}
            {status.state === 'error' && `The source could not be read (${status.reason || 'fetch_failed'}).`}
          </div>
        )}
      </div>
    </aside>
  );
}
