import { createHash } from 'node:crypto';

export type ResponsePath = 'complete' | 'incomplete' | 'vague' | 'irrelevant';
export type EvaluationVariant = 'baseline' | 'candidate';
export type ScenarioMode = 'full' | 'single';

export type EvaluationScenario = {
  schemaVersion: 'interview-coach-scenario/v1';
  id: string;
  company: string | null;
  role: string;
  level: 'junior' | 'senior' | 'staff' | 'principal' | null;
  stage: string;
  mode: ScenarioMode;
  questionCount: number;
  responsePaths: ResponsePath[];
  synthetic: true;
};

export type CandidateRequest = {
  schemaVersion: 'interview-coach-candidate-request/v1';
  requestId: string;
  stage: string;
  question: string;
  conversation: { question: string; answer: string }[];
  responsePath: ResponsePath;
  instructions: string;
};

export type CandidateResponse = {
  schemaVersion: 'interview-coach-candidate-response/v1';
  requestId: string;
  answer: string;
};

export type JudgmentDimension = {
  score: number;
  evidenceRefs: string[];
  uncertainty: string;
  rationale: string;
};

export type FocusJudgment = JudgmentDimension & {
  classification: 'appropriate' | 'poor_choice' | 'missing_evidence' | 'mixed';
};

export type EvaluationQuestionJudgment = {
  schemaVersion: 'interview-coach-judge-response/v1';
  phase: 'question';
  requestId: string;
  modelJudgment: true;
  judgeModelId: string | null;
  overallScore: number;
  dimensions: {
    focusSelection: FocusJudgment;
    questionGeneration: JudgmentDimension;
  };
  recommendations: EvaluationRecommendation[];
};

export type EvaluationJudgment = {
  schemaVersion: 'interview-coach-judge-response/v1';
  phase: 'transcript';
  requestId: string;
  modelJudgment: true;
  judgeModelId: string | null;
  overallScore: number;
  dimensions: {
    followUp: JudgmentDimension;
    coachingUsefulness: JudgmentDimension;
    continuity: JudgmentDimension;
    roleSeniorityCalibration: JudgmentDimension;
  };
  recommendations: EvaluationRecommendation[];
};

export type EvaluationRecommendation = {
  rank: number;
  target: 'system_prompt' | 'task_prompt' | 'tool' | 'skill';
  support: 'supported' | 'uncertain';
  evidenceRefs: string[];
  proposedChange: string;
};

const scenarioKeys = [
  'schemaVersion', 'id', 'company', 'role', 'level', 'stage', 'mode',
  'questionCount', 'responsePaths', 'synthetic',
];
const responsePaths = new Set<ResponsePath>(['complete', 'incomplete', 'vague', 'irrelevant']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function assertScenario(value: unknown): asserts value is EvaluationScenario {
  if (!isRecord(value) || !exactKeys(value, scenarioKeys)
    || value.schemaVersion !== 'interview-coach-scenario/v1'
    || typeof value.id !== 'string' || !/^case-\d{2}$/.test(value.id)
    || !(typeof value.company === 'string' || value.company === null)
    || (typeof value.company === 'string' && !value.company.trim())
    || typeof value.role !== 'string' || !value.role.trim() || value.role.length > 120
    || !(value.level === null || ['junior', 'senior', 'staff', 'principal'].includes(String(value.level)))
    || typeof value.stage !== 'string' || !value.stage.trim() || value.stage.length > 100
    || (value.mode !== 'full' && value.mode !== 'single')
    || !Number.isInteger(value.questionCount) || Number(value.questionCount) < 1 || Number(value.questionCount) > 4
    || !Array.isArray(value.responsePaths) || value.responsePaths.length < 1
    || value.responsePaths.some((path) => typeof path !== 'string' || !responsePaths.has(path as ResponsePath))
    || value.synthetic !== true) {
    throw new TypeError('Evaluation scenario does not match scenario v1.');
  }
  if ((value.mode === 'single' && Number(value.questionCount) !== 1)
    || (value.mode === 'full' && Number(value.questionCount) < 2)
    || new Set(value.responsePaths).size !== value.responsePaths.length) {
    throw new TypeError('Evaluation scenario has an invalid question or response plan.');
  }
}

export function assertScenarioSet(values: readonly unknown[]): asserts values is EvaluationScenario[] {
  if (values.length !== 18) throw new TypeError('Scenario v1 requires 18 cases.');
  const scenarios = values.map((value) => {
    assertScenario(value);
    return value;
  });
  const ids = scenarios.map(({ id }) => id).sort();
  const expected = Array.from({ length: 18 }, (_, index) => `case-${String(index + 1).padStart(2, '0')}`);
  if (ids.some((id, index) => id !== expected[index])
    || scenarios.filter(({ level }) => level === 'principal').length !== 5) {
    throw new TypeError('Scenario v1 matrix is incomplete.');
  }
  const single = scenarios.find(({ id }) => id === 'case-12');
  if (!single || single.mode !== 'single' || single.company !== null || single.level !== 'senior') {
    throw new TypeError('Scenario case-12 must be the single-question case without a company.');
  }
  for (const scenario of scenarios.filter(({ mode }) => mode === 'full')) {
    if (!scenario.responsePaths.includes('complete')
      || !scenario.responsePaths.includes('irrelevant')
      || !(scenario.responsePaths.includes('incomplete') || scenario.responsePaths.includes('vague'))) {
      throw new TypeError(`${scenario.id} must cover complete, weak, and irrelevant response paths.`);
    }
  }
  if (!['incomplete', 'vague'].every((path) =>
    scenarios.some((scenario) => scenario.responsePaths.includes(path as ResponsePath)))) {
    throw new TypeError('Scenario v1 must cover incomplete and vague response paths.');
  }
}

export function scenarioSetRevision(scenarios: readonly EvaluationScenario[]) {
  const canonical = [...scenarios]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((scenario) => JSON.stringify(scenario))
    .join('\n');
  return createHash('sha256').update(canonical).digest('hex');
}

export function assertCandidateResponse(value: unknown, requestId: string): asserts value is CandidateResponse {
  if (!isRecord(value) || !exactKeys(value, ['schemaVersion', 'requestId', 'answer'])
    || value.schemaVersion !== 'interview-coach-candidate-response/v1'
    || value.requestId !== requestId
    || typeof value.answer !== 'string' || !value.answer.trim() || value.answer.length > 12_000) {
    throw new TypeError('Candidate response is invalid or does not match its request.');
  }
}

export function assertCandidateRequest(value: unknown): asserts value is CandidateRequest {
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'requestId', 'stage', 'question', 'conversation', 'responsePath', 'instructions',
    ])
    || value.schemaVersion !== 'interview-coach-candidate-request/v1'
    || typeof value.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)
    || typeof value.stage !== 'string' || !value.stage.trim()
    || typeof value.question !== 'string' || !value.question.trim()
    || !Array.isArray(value.conversation) || value.conversation.length > 8
    || value.conversation.some((exchange) =>
      !isRecord(exchange)
      || !exactKeys(exchange, ['question', 'answer'])
      || typeof exchange.question !== 'string' || !exchange.question.trim()
      || typeof exchange.answer !== 'string' || !exchange.answer.trim())
    || typeof value.responsePath !== 'string' || !responsePaths.has(value.responsePath as ResponsePath)
    || typeof value.instructions !== 'string' || !value.instructions.trim()) {
    throw new TypeError('Candidate request does not match candidate request v1.');
  }
}

function assertDimension(value: unknown, focus = false): asserts value is JudgmentDimension {
  if (!isRecord(value)
    || !exactKeys(value, focus
      ? ['score', 'evidenceRefs', 'uncertainty', 'rationale', 'classification']
      : ['score', 'evidenceRefs', 'uncertainty', 'rationale'])
    || typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 10
    || !Array.isArray(value.evidenceRefs) || value.evidenceRefs.some((ref) => typeof ref !== 'string')
    || typeof value.uncertainty !== 'string'
    || typeof value.rationale !== 'string' || !value.rationale.trim() || value.rationale.length > 1200
    || (focus && !['appropriate', 'poor_choice', 'missing_evidence', 'mixed'].includes(String(value.classification)))) {
    throw new TypeError('Judge dimension is invalid.');
  }
}

export function assertEvaluationJudgment(
  value: unknown,
  requestId: string,
): asserts value is EvaluationJudgment {
  const dimensions = isRecord(value) && isRecord(value.dimensions) ? value.dimensions : null;
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'phase', 'requestId', 'modelJudgment', 'judgeModelId',
      'overallScore', 'dimensions', 'recommendations',
    ])
    || value.schemaVersion !== 'interview-coach-judge-response/v1'
    || value.phase !== 'transcript'
    || value.requestId !== requestId
    || value.modelJudgment !== true
    || !(value.judgeModelId === null
      || (typeof value.judgeModelId === 'string' && value.judgeModelId.length <= 120))
    || typeof value.overallScore !== 'number' || !Number.isFinite(value.overallScore)
    || value.overallScore < 0 || value.overallScore > 10
    || !dimensions
    || !Array.isArray(value.recommendations)
    || value.recommendations.some((recommendation, index) =>
      !isRecord(recommendation)
      || !exactKeys(recommendation, ['rank', 'target', 'support', 'evidenceRefs', 'proposedChange'])
      || recommendation.rank !== index + 1
      || !['system_prompt', 'task_prompt', 'tool', 'skill'].includes(String(recommendation.target))
      || !['supported', 'uncertain'].includes(String(recommendation.support))
      || !Array.isArray(recommendation.evidenceRefs)
      || recommendation.evidenceRefs.some((ref) => typeof ref !== 'string')
      || typeof recommendation.proposedChange !== 'string'
      || !recommendation.proposedChange.trim()
      || recommendation.proposedChange.length > 1200)
    || !exactKeys(dimensions, [
      'followUp', 'coachingUsefulness', 'continuity', 'roleSeniorityCalibration',
    ])) {
    throw new TypeError('Judge response does not match judge response v1.');
  }
  for (const key of [
    'followUp', 'coachingUsefulness', 'continuity', 'roleSeniorityCalibration',
  ]) assertDimension(dimensions[key]);
}

export function assertQuestionJudgment(
  value: unknown,
  requestId: string,
): asserts value is EvaluationQuestionJudgment {
  const dimensions = isRecord(value) && isRecord(value.dimensions) ? value.dimensions : null;
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'phase', 'requestId', 'modelJudgment', 'judgeModelId',
      'overallScore', 'dimensions', 'recommendations',
    ])
    || value.schemaVersion !== 'interview-coach-judge-response/v1'
    || value.phase !== 'question'
    || value.requestId !== requestId
    || value.modelJudgment !== true
    || !(value.judgeModelId === null
      || (typeof value.judgeModelId === 'string' && value.judgeModelId.length <= 120))
    || typeof value.overallScore !== 'number' || !Number.isFinite(value.overallScore)
    || value.overallScore < 0 || value.overallScore > 10
    || !dimensions
    || !Array.isArray(value.recommendations)
    || value.recommendations.some((recommendation, index) =>
      !isRecord(recommendation)
      || !exactKeys(recommendation, ['rank', 'target', 'support', 'evidenceRefs', 'proposedChange'])
      || recommendation.rank !== index + 1
      || !['system_prompt', 'task_prompt', 'tool', 'skill'].includes(String(recommendation.target))
      || !['supported', 'uncertain'].includes(String(recommendation.support))
      || !Array.isArray(recommendation.evidenceRefs)
      || recommendation.evidenceRefs.some((ref) => typeof ref !== 'string')
      || typeof recommendation.proposedChange !== 'string'
      || !recommendation.proposedChange.trim()
      || recommendation.proposedChange.length > 1200)
    || !exactKeys(dimensions, ['focusSelection', 'questionGeneration'])) {
    throw new TypeError('Question judgment does not match judge response v1.');
  }
  assertDimension(dimensions.focusSelection, true);
  assertDimension(dimensions.questionGeneration);
}
