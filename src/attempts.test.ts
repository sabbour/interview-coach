import { describe, expect, it } from 'vitest';
import { QUESTIONS } from './data';
import {
  createSession,
  migrateSavedAttempt,
  toSavedAttempt,
  type InterviewSettings,
  type Packet,
} from './attempts';

const settings: InterviewSettings = {
  interviewerVoiceURI: 'local-en',
  coachVoiceURI: 'local-en-2',
  character: 'neutral',
  cueSoundsEnabled: false,
  maxFollowUpsPerQuestion: 2,
};

describe('saved interview state', () => {
  it('creates a UUID attempt and keeps an independent question snapshot', () => {
    const packet: Packet[] = [];
    const attempt = createSession('Original brief', 'Product designer', 'Behavioral interview', packet, settings);

    expect(attempt.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(attempt.questions).toEqual(QUESTIONS);
    expect(attempt.questions).not.toBe(QUESTIONS);
    expect(attempt.questions[0].points).not.toBe(QUESTIONS[0].points);
    expect(attempt.settings).toEqual(settings);
    expect(attempt.brief).toBe('Original brief');
  });

  it('keeps the same attempt ID and includes the current draft when saved again', () => {
    const attempt = createSession('Original brief', 'Product designer', 'Behavioral interview', [], settings);
    const firstSave = toSavedAttempt(attempt, 'first draft');
    const secondSave = toSavedAttempt(attempt, 'updated draft');

    expect(secondSave.id).toBe(firstSave.id);
    expect(secondSave.schemaVersion).toBe(2);
    expect(secondSave.draft).toBe('updated draft');
    expect(secondSave.currentIndex).toBe(attempt.currentIndex);
  });

  it('migrates an old saved voice to the interviewer role', () => {
    const attempt = toSavedAttempt(
      createSession('Original brief', 'Product designer', 'Behavioral interview', [], settings),
      '',
    );
    const legacy = {
      ...attempt,
      schemaVersion: 1,
      settings: {
        voiceURI: 'legacy-local',
        character: 'neutral',
        cueSoundsEnabled: false,
      },
    };

    expect(migrateSavedAttempt(legacy)).toMatchObject({
      schemaVersion: 2,
      settings: {
        interviewerVoiceURI: 'legacy-local',
        coachVoiceURI: '',
        character: 'neutral',
        cueSoundsEnabled: false,
        maxFollowUpsPerQuestion: 1,
      },
    });
  });

  it('preserves the saved probe limit when a saved attempt already has one', () => {
    const attempt = toSavedAttempt(
      createSession('Original brief', 'Product designer', 'Behavioral interview', [], settings),
      '',
    );

    expect(migrateSavedAttempt(attempt).settings.maxFollowUpsPerQuestion).toBe(2);
  });
});
