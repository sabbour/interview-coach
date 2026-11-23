import { useEffect, useState } from 'react';
import { Icon } from './ui';

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const controls = window.interviewCoach?.desktopWindow;

  useEffect(() => {
    if (!controls) return;
    let active = true;
    void controls.state().then((state) => {
      if (active) setMaximized(state.maximized);
    });
    const unsubscribe = controls.onStateChange((state) => {
      if (active) setMaximized(state.maximized);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controls]);

  if (!controls) return null;
  return (
    <div className="window-controls" aria-label="Window controls">
      <button
        type="button"
        aria-label="Minimize"
        title="Minimize"
        onClick={() => void controls.minimize()}
      >
        <span className="window-control-minimize" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
        onClick={() => void controls.toggleMaximize().then((state) =>
          setMaximized(state.maximized))}
      >
        <span
          className={maximized ? 'window-control-restore' : 'window-control-maximize'}
          aria-hidden="true"
        />
      </button>
      <button
        className="window-control-close"
        type="button"
        aria-label="Close"
        title="Close"
        onClick={() => void controls.close()}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
