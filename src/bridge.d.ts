import type { InterviewCoachAPI } from '../desktop/contracts';

declare global {
  interface Window {
    interviewCoach?: InterviewCoachAPI;
  }
}

export {};
