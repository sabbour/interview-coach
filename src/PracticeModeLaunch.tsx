import { useId } from 'react';
import type { PracticeMode } from './agent/types';
import type { InterviewSession } from './attempts';
import { practiceModeLabel } from './practice-modes';
import { buildHiringCommitteeScorecard, selectDrillTarget, type ScorecardEntry } from './scorecard';

export type PracticeLaunch = { mode: PracticeMode; drill?: ScorecardEntry };

const PRACTICE_MODES: readonly PracticeMode[] = ['interview', 'case', 'writing'];
const DRILL_HINT = 'Drill unlocks after Coach scores an anchor 0/2 or 1/2.';

type PracticeModeLaunchProps = {
  session: InterviewSession;
  className: string;
  buttonClassName: string;
  disabled?: boolean;
  showDrillHint?: boolean;
  onLaunch: (launch: PracticeLaunch) => void;
};

export function PracticeModeLaunch({
  session,
  className,
  buttonClassName,
  disabled = false,
  showDrillHint = false,
  onLaunch,
}: PracticeModeLaunchProps) {
  const hintId = useId();
  const mode = session.mode ?? 'interview';
  const drill = selectDrillTarget(buildHiringCommitteeScorecard(session));
  return (
    <div className={className} role="group" aria-label="Practice another mode">
      {PRACTICE_MODES.filter((item) => item !== mode).map((item) => (
        <button
          key={item}
          className={buttonClassName}
          type="button"
          disabled={disabled}
          onClick={() => onLaunch({ mode: item })}
        >
          Practice {practiceModeLabel(item)}
        </button>
      ))}
      <button
        className={buttonClassName}
        type="button"
        disabled={disabled || !drill}
        title={drill ? undefined : DRILL_HINT}
        aria-describedby={drill ? undefined : hintId}
        onClick={() => drill && onLaunch({ mode, drill })}
      >
        {drill ? `Drill ${drill.anchorLabel}` : 'Drill'}
      </button>
      {!drill && (
        <span id={hintId} className={showDrillHint ? 'practice-launch-hint' : 'sr-only'}>{DRILL_HINT}</span>
      )}
    </div>
  );
}
