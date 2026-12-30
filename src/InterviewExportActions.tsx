import { useEffect, useRef, useState } from 'react';
import type { InterviewSession } from './attempts';
import { createInterviewExport } from './interview-export';

type InterviewExportActionsProps = {
  session: InterviewSession;
  className?: string;
};

export function InterviewExportActions({ session, className = '' }: InterviewExportActionsProps) {
  const [status, setStatus] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const manualCopyRef = useRef<HTMLTextAreaElement>(null);
  const exported = createInterviewExport(session);

  useEffect(() => {
    if (!manualCopy) return;
    manualCopyRef.current?.focus();
    manualCopyRef.current?.select();
  }, [manualCopy]);

  const legacyCopy = (text: string) => {
    if (typeof document.execCommand !== 'function') return false;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.append(textarea);
    textarea.focus();
    textarea.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      textarea.remove();
    }
  };

  const copyMarkdown = async () => {
    setManualCopy(false);
    try {
      if (!window.interviewCoach?.clipboard) throw new Error('Desktop clipboard is unavailable.');
      await window.interviewCoach.clipboard.writeText(exported.markdown);
      setStatus('Markdown copied.');
      return;
    } catch {
      // Continue to browser and legacy fallbacks.
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(exported.markdown);
      setStatus('Markdown copied.');
      return;
    } catch {
      // Continue to the legacy copy command.
    }
    if (legacyCopy(exported.markdown)) {
      setStatus('Markdown copied.');
      return;
    }
    setManualCopy(true);
    setStatus('Copy failed. Select the Markdown below and copy it manually, or use Save Markdown.');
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
        <p>Copy or save the questions and criteria in the order shown. The export does not include packet files or your answers.</p>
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
      {manualCopy ? (
        <div className="interview-export-manual">
          <label htmlFor={`interview-export-markdown-${session.id}`}>Copy Markdown manually</label>
          <textarea
            id={`interview-export-markdown-${session.id}`}
            ref={manualCopyRef}
            value={exported.markdown}
            readOnly
            rows={12}
          />
        </div>
      ) : null}
    </section>
  );
}
