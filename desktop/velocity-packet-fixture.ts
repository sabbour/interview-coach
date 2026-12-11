import type { PacketField, PacketKind } from '@agent-core';

export const velocityRole = 'Principal Platform Product Manager';
export const velocityStage = 'Hiring manager';
export const velocityStory = 'AKS agent runtime';
export const velocityQuestion = 'Walk me through the AKS agent runtime project. What decisions did you own?';
export const velocitySpoiler = 'You set the strategy for the AKS agent runtime. Your team needed to run model-generated code safely, but slow startup could leave customers waiting. Why did the team choose Kata over containers that share the host kernel, and what did you measure to see if the trade-off was worth it?';

export const velocityPackets = [
  {
    id: 'stage', label: 'Round notes.md', kind: 'stage_prep',
    findings: [
      { field: 'stage', text: velocityStage, quote: 'Round: Hiring manager.' },
      { field: 'interviewer_role', text: 'Director of Platform', quote: 'Interviewer: Director of Platform.' },
      { field: 'focus_area', text: 'Ownership of platform decisions', quote: 'Focus on ownership of platform decisions.' },
      { field: 'expected_question', text: 'Describe a project you owned.', quote: 'Expect: Describe a project you owned.' },
      { field: 'trap', text: 'Distinguish your work from the team’s work.', quote: 'Avoid saying “we” when describing your own decision.' },
    ],
  },
  {
    id: 'role', label: 'Modernization brief.md', kind: 'target_role',
    findings: [
      { field: 'title', text: velocityRole, quote: 'Position: Principal Platform Product Manager.' },
      { field: 'level', text: 'Principal', quote: 'Level: Principal.' },
      { field: 'team_charter', text: 'Modernize the deployment platform.', quote: 'The team will modernize the deployment platform.' },
      { field: 'responsibility', text: 'Set priorities for platform modernization', quote: 'Set priorities for platform modernization.' },
    ],
  },
  {
    id: 'candidate', label: 'Candidate projects.md', kind: 'candidate_experience',
    findings: [
      { field: 'project', text: velocityStory, quote: 'I led the AKS agent runtime project.' },
      { field: 'technology_choice', text: 'Kata', quote: 'I chose Kata over containers that share the host kernel.' },
      { field: 'trade_off', text: 'Slow startup', quote: 'Slow startup was the main drawback.' },
      { field: 'root_cause', text: 'Run model-generated code safely', quote: 'We needed to run model-generated code safely.' },
      { field: 'metric', text: '25% fewer timeouts', quote: 'The pilot had 25% fewer timeouts.' },
    ],
  },
] as const satisfies readonly {
  id: string;
  label: string;
  kind: PacketKind;
  findings: readonly { field: PacketField; text: string; quote: string }[];
}[];

export const velocityExcerpts = velocityPackets.map(({ id, label, findings }) => ({
  id, label, locator: label,
  text: [...findings.map(({ quote }) => quote), 'Private note for file handling only.'].join('\n'),
}));

export const velocityClaims = velocityPackets.flatMap(({ id, kind, findings }) =>
  findings.map(({ field, text, quote }, index) => ({
    id: `${id}-${index + 1}`, sourceId: id, packetKind: kind, packetField: field, text, quote,
  })));
