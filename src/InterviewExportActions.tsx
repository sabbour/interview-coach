import { useState } from 'react';
import type { InterviewSession } from './attempts';
import { createInterviewExport } from './interview-export';

type InterviewExportActionsProps = {
  session: InterviewSession;
  className?: string;
};

export function InterviewExportActions({ session, className = '' }: InterviewExportActionsProps) {
  const [status, setStatus] = useState('');
  const exported = createInterviewExport(session);

  const copyMarkdown = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(exported.markdown);
      setStatus('Markdown copied.');
    } catch {
      setStatus('Copy failed. Use Save Markdown instead.');
    }
  };

  const saveMarkdown = () => {
    try {
      const url = URL.createObjectURL(new Blob([exported.markdown], { type: 'text/markdown;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = exported.filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setStatus('Markdown download started.');
    } catch {
      setStatus('Save failed. Use Copy Markdown instead.');
    }
  };

  return (
    <section
      className={`interview-export${className ? ` ${className}` : ''}`}
      aria-labelledby={`interview-export-title-${session.id}`}
    >
      <div>
        <h3 id={`interview-export-title-${session.id}`}>Use in another assistant</h3>
        <p>Copy the role, questions, and answer criteria. Packet text and answers are excluded.</p>
      </div>
      <div className="interview-export-actions">
        <button className="secondary-button" type="button" onClick={() => void copyMarkdown()}>
          Copy Markdown
        </button>
        <button className="secondary-button" type="button" onClick={saveMarkdown}>
          Save Markdown
        </button>
      </div>
      <p className="interview-export-status" role="status" aria-live="polite">{status}</p>
    </section>
  );
}
