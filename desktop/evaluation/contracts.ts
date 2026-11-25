import { createHash } from 'node:crypto';

export type ResponsePath = 'complete' | 'incomplete' | 'vague' | 'irrelevant';
export type PersonaTarget = 'excellent' | 'adequate' | 'off-target';
export type EvaluationVariant = 'baseline' | 'candidate';
export type EvaluationScenarioSet = 'v1' | 'focused-v1';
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
  schemaVersion: 'interview-coach-candidate-request/v2';
  requestId: string;
  question: string;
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

export type RelevanceClassification =
  | 'relevant'
  | 'mixed'
  | 'not_relevant'
  | 'insufficient_evidence';

export type RelevanceJudgment = JudgmentDimension & {
  classification: RelevanceClassification;
};

export type CompanyRelevanceJudgment = Omit<RelevanceJudgment, 'score'> & {
  score: number;
} | Omit<JudgmentDimension, 'score'> & {
  score: null;
  classification: 'unknown';
};

export type LegacyEvaluationQuestionJudgment = {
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

export type ExpandedEvaluationQuestionJudgment = {
  schemaVersion: 'interview-coach-judge-response/v2';
  phase: 'question';
  requestId: string;
  modelJudgment: true;
  judgeModelId: string | null;
  overallScore: number;
  dimensions: {
    focusSelection: FocusJudgment;
    roleRelevance: RelevanceJudgment;
    companyRelevance: CompanyRelevanceJudgment;
    selectedFocusRelevance: RelevanceJudgment;
    questionGeneration: JudgmentDimension;
  };
  companyEvidence: {
    status: 'available' | 'unavailable';
    researchStatus: 'not_needed' | 'completed' | 'not_attempted';
    provenance: CompanyEvidenceProvenance[];
    researchAttempts?: CompanyEvidenceResearchAttempt[];
  };
  recommendations: EvaluationRecommendation[];
};

export type CompanyEvidenceProvenance = {
  basis: 'provided' | 'researched';
  sourceType: 'official_company' | 'blog_or_guidance' | 'community_report';
  scope: 'role' | 'stage' | 'role_and_stage';
  sourceId: string;
  title: string;
  url: string;
  evidence: string;
  claimId: string | null;
};

export type CompanyEvidenceResearchAttempt = {
  query: string;
  status: 'completed' | 'empty' | 'failed';
  sourceCount: number;
  errorCode: string | null;
};

export type EvaluationQuestionJudgment =
  | LegacyEvaluationQuestionJudgment
  | ExpandedEvaluationQuestionJudgment;

export type QuestionJudgeRequest = {
  schemaVersion: 'interview-coach-judge-request/v2';
  requestId: string;
  phase: 'question';
  modelJudgment: true;
  instructions: string;
  responseContract: {
    schemaVersion: ExpandedEvaluationQuestionJudgment['schemaVersion'];
    phase: 'question';
    requestId: string;
    modelJudgment: true;
    judgeModelId: string;
    overallScore: string;
    dimensions: Record<string, unknown>;
    companyEvidence: {
      status: readonly string[];
      researchStatus: readonly string[];
      researchAttempts?: readonly unknown[];
      provenance: readonly unknown[];
    };
    recommendations: unknown[];
  };
  context: { role: string; company: string | null; stage: string; level: string | null };
  roleBrief: unknown;
  sources: readonly {
    id: string;
    title: string;
    url: string;
    urlHash: string;
    contentHash: string;
    text: string;
  }[];
  question: { id: string; text: string };
  selectedFocus: { competency: string; claimIds: readonly string[]; generic: boolean };
  rubric: readonly {
    id: string;
    label: string;
    coveredWhen: string;
    partialWhen: string;
  }[];
  companyEvidenceStatus: 'research_required' | 'unavailable';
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

export type CoachFeedbackJudgment = {
  schemaVersion: 'interview-coach-coach-feedback-judge-response/v1';
  phase: 'coach_feedback';
  requestId: string;
  turnId: string;
  answerVersion: string;
  modelJudgment: true;
  judgeModelId: string | null;
  overallScore: number;
  dimensions: {
    strengths: JudgmentDimension;
    gaps: JudgmentDimension;
    actionability: JudgmentDimension;
    calibration: JudgmentDimension;
  };
};

export type CoachFeedbackJudgeRequest = {
  schemaVersion: 'interview-coach-coach-feedback-judge-request/v1';
  phase: 'coach_feedback';
  requestId: string;
  turnId: string;
  answerVersion: string;
  modelJudgment: true;
  instructions: string;
  responseContract: {
    schemaVersion: CoachFeedbackJudgment['schemaVersion'];
    phase: 'coach_feedback';
    requestId: string;
    turnId: string;
    answerVersion: string;
    modelJudgment: true;
    judgeModelId: string;
    overallScore: string;
    dimensions: Record<string, string>;
  };
  question: { id: string; text: string };
  answer: string;
  rubric: readonly {
    id: string;
    label: string;
    coveredWhen: string;
    partialWhen: string;
  }[];
  coachFeedback: { strength: string | null; improvement: string | null };
  observations: unknown[];
  coachOperationStatus: 'queued' | 'running' | 'completed' | 'failed';
};

export type CoachGuidanceJudgment = {
  schemaVersion: 'interview-coach-coach-guidance-judge-response/v1';
  phase: 'coach_guidance';
  requestId: string;
  questionId: string;
  modelJudgment: true;
  judgeModelId: string | null;
  overallScore: number;
  dimensions: {
    relevance: JudgmentDimension;
    practicalUsefulness: JudgmentDimension;
    grounding: JudgmentDimension;
    noInventedExperienceOrScriptedAnswer: JudgmentDimension;
  };
};

export type CoachGuidanceJudgeRequest = {
  schemaVersion: 'interview-coach-coach-guidance-judge-request/v1';
  phase: 'coach_guidance';
  requestId: string;
  questionId: string;
  modelJudgment: true;
  instructions: string;
  responseContract: {
    schemaVersion: CoachGuidanceJudgment['schemaVersion'];
    phase: 'coach_guidance';
    requestId: string;
    questionId: string;
    modelJudgment: true;
    judgeModelId: string;
    overallScore: string;
    dimensions: Record<string, string>;
  };
  context: { role: string; company: string | null; stage: string; level: string | null };
  roleBrief: unknown;
  sources: {
    id: string;
    title: string;
    url: string;
    urlHash: string;
    contentHash: string;
    text: string;
  }[];
  question: { id: string; text: string };
  rubric: readonly {
    id: string;
    label: string;
    coveredWhen: string;
    partialWhen: string;
  }[];
  guidance: string;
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

export function assertScenarioSet(
  values: readonly unknown[],
  scenarioSet: EvaluationScenarioSet = 'v1',
): asserts values is EvaluationScenario[] {
  const scenarios = values.map((value) => {
    assertScenario(value);
    return value;
  });
  if (scenarioSet === 'focused-v1') {
    const expectedIds = ['case-01', 'case-02'];
    const ids = scenarios.map(({ id }) => id).sort();
    const expectedResponsePaths = ['complete', 'irrelevant', 'vague'];
    const expectedCompanies = new Map([['case-01', 'Microsoft'], ['case-02', 'Google']]);
    if (ids.length !== expectedIds.length
      || ids.some((id, index) => id !== expectedIds[index])
      || scenarios.some((scenario) => scenario.company !== expectedCompanies.get(scenario.id)
        || scenario.role !== 'Product manager'
        || scenario.level !== 'principal'
        || scenario.stage !== 'Hiring manager'
        || scenario.mode !== 'full'
        || scenario.questionCount < 2
        || scenario.questionCount > 3
        || [...scenario.responsePaths].sort().join(',') !== expectedResponsePaths.join(','))) {
      throw new TypeError('Scenario focused-v1 requires the Microsoft and Google principal Product Manager hiring-manager cases.');
    }
    return;
  }
  if (scenarioSet !== 'v1') throw new TypeError(`Unknown evaluation scenario set: ${scenarioSet}.`);
  if (values.length !== 18) throw new TypeError('Scenario v1 requires 18 cases.');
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

export function scenarioSetRevision(
  scenarios: readonly EvaluationScenario[],
  scenarioSet?: EvaluationScenarioSet,
) {
  const canonical = [...scenarios]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((scenario) => JSON.stringify(scenario))
    .join('\n');
  return createHash('sha256')
    .update(scenarioSet === 'focused-v1' ? 'focused-v1\n' : '')
    .update(canonical)
    .digest('hex');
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
      'schemaVersion', 'requestId', 'question', 'responsePath', 'instructions',
    ])
    || value.schemaVersion !== 'interview-coach-candidate-request/v2'
    || typeof value.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)
    || typeof value.question !== 'string' || !value.question.trim()
    || typeof value.responsePath !== 'string' || !responsePaths.has(value.responsePath as ResponsePath)
    || typeof value.instructions !== 'string' || !value.instructions.trim()) {
    throw new TypeError('Candidate request does not match candidate request v2.');
  }
}

export function personaTargetForResponsePath(responsePath: ResponsePath): PersonaTarget {
  if (responsePath === 'complete') return 'excellent';
  if (responsePath === 'incomplete' || responsePath === 'vague') return 'adequate';
  return 'off-target';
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

function assertRelevanceDimension(value: unknown): asserts value is RelevanceJudgment {
  if (!isRecord(value)
    || !exactKeys(value, ['score', 'evidenceRefs', 'uncertainty', 'rationale', 'classification'])
    || typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 10
    || !Array.isArray(value.evidenceRefs) || value.evidenceRefs.some((ref) => typeof ref !== 'string')
    || typeof value.uncertainty !== 'string'
    || typeof value.rationale !== 'string' || !value.rationale.trim() || value.rationale.length > 1200
    || !['relevant', 'mixed', 'not_relevant', 'insufficient_evidence'].includes(String(value.classification))) {
    throw new TypeError('Question relevance dimension is invalid.');
  }
}

function assertCompanyRelevanceDimension(
  value: unknown,
  mustBeUnknown: boolean,
): asserts value is CompanyRelevanceJudgment {
  if (!isRecord(value)
    || !exactKeys(value, ['score', 'evidenceRefs', 'uncertainty', 'rationale', 'classification'])
    || !Array.isArray(value.evidenceRefs) || value.evidenceRefs.some((ref) => typeof ref !== 'string')
    || typeof value.uncertainty !== 'string'
    || typeof value.rationale !== 'string' || !value.rationale.trim() || value.rationale.length > 1200
    || (value.score === null
      ? value.classification !== 'unknown'
      : typeof value.score !== 'number' || !Number.isFinite(value.score) || value.score < 0 || value.score > 10
        || !['relevant', 'mixed', 'not_relevant', 'insufficient_evidence'].includes(String(value.classification)))
    || (mustBeUnknown && (value.score !== null || value.classification !== 'unknown' || value.evidenceRefs.length !== 0))) {
    throw new TypeError('Company relevance must be unknown without usable company evidence.');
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
  const companyEvidence = isRecord(value) && isRecord(value.companyEvidence)
    ? value.companyEvidence
    : null;
  if (!isRecord(value)
    || (value.schemaVersion === 'interview-coach-judge-response/v2'
      ? !exactKeys(value, [
        'schemaVersion', 'phase', 'requestId', 'modelJudgment', 'judgeModelId',
        'overallScore', 'dimensions', 'companyEvidence', 'recommendations',
      ])
      : !exactKeys(value, [
        'schemaVersion', 'phase', 'requestId', 'modelJudgment', 'judgeModelId',
        'overallScore', 'dimensions', 'recommendations',
      ]))
    || !['interview-coach-judge-response/v1', 'interview-coach-judge-response/v2'].includes(String(value.schemaVersion))
    || value.phase !== 'question'
    || value.requestId !== requestId
    || value.modelJudgment !== true
    || !(value.judgeModelId === null
      || (typeof value.judgeModelId === 'string' && value.judgeModelId.length <= 120))
    || typeof value.overallScore !== 'number' || !Number.isFinite(value.overallScore)
    || value.overallScore < 0 || value.overallScore > 10
    || !dimensions
    || !Array.isArray(value.recommendations)
    || (value.schemaVersion === 'interview-coach-judge-response/v2'
      && !companyEvidence)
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
    || (value.schemaVersion === 'interview-coach-judge-response/v1'
      ? !exactKeys(dimensions, ['focusSelection', 'questionGeneration'])
      : !exactKeys(dimensions, [
        'focusSelection', 'roleRelevance', 'companyRelevance', 'selectedFocusRelevance', 'questionGeneration',
      ]))) {
    throw new TypeError('Question judgment does not match its response contract.');
  }
  assertDimension(dimensions.focusSelection, true);
  assertDimension(dimensions.questionGeneration);
  if (value.schemaVersion === 'interview-coach-judge-response/v2') {
    if (!companyEvidence) throw new TypeError('Question judge company evidence provenance is invalid.');
    const companyProvenance: unknown[] = Array.isArray(companyEvidence.provenance)
      ? companyEvidence.provenance
      : [];
    assertRelevanceDimension(dimensions.roleRelevance);
    const companyEvidenceKeys = Object.keys(companyEvidence).sort();
    const requiredCompanyEvidenceKeys = ['provenance', 'researchStatus', 'status'];
    if ((companyEvidenceKeys.join(',') !== requiredCompanyEvidenceKeys.join(',')
        && companyEvidenceKeys.join(',') !== [...requiredCompanyEvidenceKeys, 'researchAttempts'].sort().join(','))
      || !['available', 'unavailable'].includes(String(companyEvidence.status))
      || !['not_needed', 'completed', 'not_attempted'].includes(String(companyEvidence.researchStatus))
      || !Array.isArray(companyEvidence.provenance)
      || companyProvenance.length > 6
      || companyProvenance.some((source) =>
        !isRecord(source)
        || !exactKeys(source, [
          'basis', 'sourceType', 'scope', 'sourceId', 'title', 'url', 'evidence', 'claimId',
        ])
        || !['provided', 'researched'].includes(String(source.basis))
        || !['official_company', 'blog_or_guidance', 'community_report'].includes(String(source.sourceType))
        || !['role', 'stage', 'role_and_stage'].includes(String(source.scope))
        || typeof source.sourceId !== 'string' || !source.sourceId.trim()
        || typeof source.title !== 'string' || !source.title.trim()
        || typeof source.url !== 'string' || !isPublicEvidenceUrl(source.url)
        || typeof source.evidence !== 'string' || !source.evidence.trim() || source.evidence.length > 1200
        || !(source.claimId === null || (typeof source.claimId === 'string' && source.claimId.trim())))
      || (companyEvidence.status === 'available' && companyProvenance.length < 1)
      || (companyEvidence.status === 'unavailable' && companyProvenance.length !== 0)
      || (companyEvidence.status === 'unavailable'
        && companyEvidence.researchStatus === 'not_needed')
      || (companyEvidence.status === 'available'
        && companyEvidence.researchStatus === 'not_attempted')) {
      throw new TypeError('Question judge company evidence provenance is invalid.');
    }
    if (companyEvidence.researchAttempts !== undefined
      && (!Array.isArray(companyEvidence.researchAttempts)
        || companyEvidence.researchAttempts.length > 6
        || companyEvidence.researchAttempts.some((attempt) =>
          !isRecord(attempt)
          || !exactKeys(attempt, ['query', 'status', 'sourceCount', 'errorCode'])
          || typeof attempt.query !== 'string' || !attempt.query.trim() || attempt.query.length > 200
          || !['completed', 'empty', 'failed'].includes(String(attempt.status))
          || !Number.isInteger(attempt.sourceCount) || Number(attempt.sourceCount) < 0
          || !(attempt.errorCode === null
            || (typeof attempt.errorCode === 'string' && attempt.errorCode.length <= 80))))) {
      throw new TypeError('Question judge company research attempts are invalid.');
    }
    assertCompanyRelevanceDimension(dimensions.companyRelevance, companyEvidence.status === 'unavailable');
    if ((companyEvidence.status === 'available' && dimensions.companyRelevance.score === null)
      || (companyEvidence.status === 'unavailable' && dimensions.companyRelevance.score !== null)) {
      throw new TypeError('Company relevance score must match its evidence status.');
    }
    assertRelevanceDimension(dimensions.selectedFocusRelevance);
  }
}

function isPublicEvidenceUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol)
      && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function assertQuestionJudgeRequest(value: unknown): asserts value is QuestionJudgeRequest | Record<string, unknown> {
  if (!isRecord(value)
    || !['interview-coach-judge-request/v1', 'interview-coach-judge-request/v2'].includes(String(value.schemaVersion))
    || value.phase !== 'question'
    || typeof value.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)
    || value.modelJudgment !== true
    || typeof value.instructions !== 'string' || !value.instructions.trim()
    || !isRecord(value.context)
    || !exactKeys(value.context, ['role', 'company', 'stage', 'level'])
    || typeof value.context.role !== 'string'
    || !(value.context.company === null || typeof value.context.company === 'string')
    || typeof value.context.stage !== 'string'
    || !(value.context.level === null || typeof value.context.level === 'string')
    || !(value.roleBrief === null || isRecord(value.roleBrief))
    || !Array.isArray(value.sources)
    || value.sources.some((source) => !isRecord(source)
      || !exactKeys(source, ['id', 'title', 'url', 'urlHash', 'contentHash', 'text'])
      || Object.values(source).some((field) => typeof field !== 'string'))
    || !isRecord(value.question)
    || !exactKeys(value.question, ['id', 'text'])
    || typeof value.question.id !== 'string' || !value.question.id
    || typeof value.question.text !== 'string' || !value.question.text
    || !Array.isArray(value.rubric) || value.rubric.length < 1
    || value.rubric.some((anchor) => !isRecord(anchor)
      || !exactKeys(anchor, ['id', 'label', 'coveredWhen', 'partialWhen'])
      || Object.values(anchor).some((field) => typeof field !== 'string'))
    || !isRecord(value.responseContract)
    || value.responseContract.phase !== 'question'
    || value.responseContract.requestId !== value.requestId
    || value.responseContract.modelJudgment !== true) {
    throw new TypeError('Question judge request does not match its contract.');
  }
  if (value.schemaVersion === 'interview-coach-judge-request/v1') {
    if (!exactKeys(value, [
      'schemaVersion', 'requestId', 'phase', 'modelJudgment', 'instructions', 'responseContract',
      'context', 'roleBrief', 'sources', 'question', 'rubric',
    ])) throw new TypeError('Legacy question judge request has unexpected fields.');
    return;
  }
  if (!exactKeys(value, [
    'schemaVersion', 'requestId', 'phase', 'modelJudgment', 'instructions', 'responseContract',
    'context', 'roleBrief', 'sources', 'question', 'selectedFocus', 'rubric', 'companyEvidenceStatus',
  ])
    || value.roleBrief !== null
    || !Array.isArray(value.sources) || value.sources.length !== 0
    || !isRecord(value.selectedFocus)
    || !exactKeys(value.selectedFocus, ['competency', 'claimIds', 'generic'])
    || typeof value.selectedFocus.competency !== 'string'
    || !Array.isArray(value.selectedFocus.claimIds)
    || value.selectedFocus.claimIds.length !== 0
    || typeof value.selectedFocus.generic !== 'boolean'
    || !['research_required', 'unavailable'].includes(String(value.companyEvidenceStatus))) {
    throw new TypeError('Question judge request v2 is invalid.');
  }
}

export function assertCoachFeedbackJudgment(
  value: unknown,
  requestId: string,
  turnId: string,
  answerVersion: string,
): asserts value is CoachFeedbackJudgment {
  const dimensions = isRecord(value) && isRecord(value.dimensions) ? value.dimensions : null;
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'phase', 'requestId', 'turnId', 'answerVersion', 'modelJudgment',
      'judgeModelId', 'overallScore', 'dimensions',
    ])
    || value.schemaVersion !== 'interview-coach-coach-feedback-judge-response/v1'
    || value.phase !== 'coach_feedback'
    || value.requestId !== requestId
    || value.turnId !== turnId
    || value.answerVersion !== answerVersion
    || value.modelJudgment !== true
    || !(value.judgeModelId === null
      || (typeof value.judgeModelId === 'string' && value.judgeModelId.length <= 120))
    || typeof value.overallScore !== 'number' || !Number.isFinite(value.overallScore)
    || value.overallScore < 0 || value.overallScore > 10
    || !dimensions
    || !exactKeys(dimensions, ['strengths', 'gaps', 'actionability', 'calibration'])) {
    throw new TypeError('Coach feedback judgment is invalid or does not match its request.');
  }
  for (const key of ['strengths', 'gaps', 'actionability', 'calibration']) {
    assertDimension(dimensions[key]);
  }
}

export function assertCoachFeedbackJudgeRequest(value: unknown): asserts value is CoachFeedbackJudgeRequest {
  const observationKeys = [
    'id', 'answerId', 'questionId', 'anchorId', 'rating', 'quote', 'quoteRange', 'reason', 'provenance',
  ];
  const provenanceKeys = [
    'operation', 'interviewId', 'requestId', 'turnId', 'answerVersion', 'evidenceRevision',
    'bundleRevision', 'rubricVersion', 'roleId', 'roleVersion', 'skillId', 'skillVersion',
    'promptVersion', 'schemaVersion',
  ];
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'phase', 'requestId', 'turnId', 'answerVersion', 'modelJudgment',
      'instructions', 'responseContract', 'question', 'answer', 'rubric',
      'coachFeedback', 'observations', 'coachOperationStatus',
    ])
    || value.schemaVersion !== 'interview-coach-coach-feedback-judge-request/v1'
    || value.phase !== 'coach_feedback'
    || typeof value.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)
    || typeof value.turnId !== 'string'
    || typeof value.answerVersion !== 'string'
    || value.modelJudgment !== true
    || typeof value.instructions !== 'string' || !value.instructions.trim()
    || !isRecord(value.responseContract)
    || !exactKeys(value.responseContract, [
      'schemaVersion', 'phase', 'requestId', 'turnId', 'answerVersion', 'modelJudgment',
      'judgeModelId', 'overallScore', 'dimensions',
    ])
    || value.responseContract.schemaVersion !== 'interview-coach-coach-feedback-judge-response/v1'
    || value.responseContract.phase !== 'coach_feedback'
    || value.responseContract.requestId !== value.requestId
    || value.responseContract.turnId !== value.turnId
    || value.responseContract.answerVersion !== value.answerVersion
    || value.responseContract.modelJudgment !== true
    || value.responseContract.judgeModelId !== 'string or null'
    || value.responseContract.overallScore !== 'number from 0 to 10'
    || !isRecord(value.responseContract.dimensions)
    || !exactKeys(value.responseContract.dimensions, ['strengths', 'gaps', 'actionability', 'calibration'])
    || Object.values(value.responseContract.dimensions).some((shape) =>
      shape !== 'score, evidenceRefs, uncertainty, rationale')
    || !isRecord(value.question)
    || typeof value.question.id !== 'string' || !value.question.id
    || typeof value.question.text !== 'string' || !value.question.text
    || typeof value.answer !== 'string' || !value.answer
    || !Array.isArray(value.rubric) || value.rubric.length < 1 || value.rubric.length > 10
    || value.rubric.some((anchor) =>
      !isRecord(anchor)
      || !exactKeys(anchor, ['id', 'label', 'coveredWhen', 'partialWhen'])
      || typeof anchor.id !== 'string' || !anchor.id
      || typeof anchor.label !== 'string' || !anchor.label
      || typeof anchor.coveredWhen !== 'string' || !anchor.coveredWhen
      || typeof anchor.partialWhen !== 'string' || !anchor.partialWhen)
    || !isRecord(value.coachFeedback)
    || !exactKeys(value.coachFeedback, ['strength', 'improvement'])
    || !(value.coachFeedback.strength === null
      || (typeof value.coachFeedback.strength === 'string' && value.coachFeedback.strength.length <= 1000))
    || !(value.coachFeedback.improvement === null
      || (typeof value.coachFeedback.improvement === 'string' && value.coachFeedback.improvement.length <= 1000))
    || !Array.isArray(value.observations)
    || value.observations.length > 10
    || !['queued', 'running', 'completed', 'failed'].includes(String(value.coachOperationStatus))) {
    throw new TypeError('Coach feedback judge request does not match coach feedback request v1.');
  }
  const anchorIds = new Set((value.rubric as Record<string, unknown>[]).map(({ id }) => id));
  if (anchorIds.size !== value.rubric.length
    || (value.observations as unknown[]).some((item) => {
      if (!isRecord(item) || !exactKeys(item, observationKeys)
        || typeof item.anchorId !== 'string' || !anchorIds.has(item.anchorId)
        || item.id !== `${value.turnId}:${item.anchorId}`
        || item.answerId !== value.turnId
        || item.questionId !== (value.question as Record<string, unknown>).id
        || !['covered', 'partial', 'missing', 'not_assessed'].includes(String(item.rating))
        || typeof item.reason !== 'string' || !item.reason
        || !(item.quote === null || typeof item.quote === 'string')) return true;
      const quoteRange = item.quoteRange;
      if (item.quote === null) {
        if (quoteRange !== null || item.rating === 'covered' || item.rating === 'partial') return true;
      } else if (typeof item.quote !== 'string'
        || !isRecord(quoteRange)
        || !exactKeys(quoteRange, ['start', 'end'])
        || !Number.isInteger(quoteRange.start)
        || !Number.isInteger(quoteRange.end)
        || quoteRange.start !== (value.answer as string).indexOf(item.quote)
        || quoteRange.end !== quoteRange.start + item.quote.length
        || (item.rating !== 'covered' && item.rating !== 'partial')) {
        return true;
      }
      const provenance = item.provenance;
      return !isRecord(provenance)
        || !exactKeys(provenance, provenanceKeys)
        || provenance.operation !== 'observe'
        || provenance.turnId !== value.turnId
        || provenance.answerVersion !== value.answerVersion
        || provenance.roleId !== 'coach'
        || provenance.skillId !== 'observe'
        || provenanceFields(provenance).some((field) => typeof field !== 'string' || !field);
    })) {
    throw new TypeError('Coach feedback judge request contains invalid observation evidence.');
  }
}

export function assertCoachGuidanceJudgment(
  value: unknown,
  requestId: string,
  questionId: string,
): asserts value is CoachGuidanceJudgment {
  const dimensions = isRecord(value) && isRecord(value.dimensions) ? value.dimensions : null;
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'phase', 'requestId', 'questionId', 'modelJudgment',
      'judgeModelId', 'overallScore', 'dimensions',
    ])
    || value.schemaVersion !== 'interview-coach-coach-guidance-judge-response/v1'
    || value.phase !== 'coach_guidance'
    || value.requestId !== requestId
    || value.questionId !== questionId
    || value.modelJudgment !== true
    || !(value.judgeModelId === null
      || (typeof value.judgeModelId === 'string' && value.judgeModelId.length <= 120))
    || typeof value.overallScore !== 'number' || !Number.isFinite(value.overallScore)
    || value.overallScore < 0 || value.overallScore > 10
    || !dimensions
    || !exactKeys(dimensions, [
      'relevance', 'practicalUsefulness', 'grounding', 'noInventedExperienceOrScriptedAnswer',
    ])) {
    throw new TypeError('Coach guidance judgment is invalid or does not match its request.');
  }
  for (const key of [
    'relevance', 'practicalUsefulness', 'grounding', 'noInventedExperienceOrScriptedAnswer',
  ]) assertDimension(dimensions[key]);
}

export function assertCoachGuidanceJudgeRequest(value: unknown): asserts value is CoachGuidanceJudgeRequest {
  if (!isRecord(value)
    || !exactKeys(value, [
      'schemaVersion', 'phase', 'requestId', 'questionId', 'modelJudgment', 'instructions',
      'responseContract', 'context', 'roleBrief', 'sources', 'question', 'rubric', 'guidance',
    ])
    || value.schemaVersion !== 'interview-coach-coach-guidance-judge-request/v1'
    || value.phase !== 'coach_guidance'
    || typeof value.requestId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.requestId)
    || typeof value.questionId !== 'string' || !value.questionId
    || value.modelJudgment !== true
    || typeof value.instructions !== 'string' || !value.instructions.trim()
    || !isRecord(value.responseContract)
    || !exactKeys(value.responseContract, [
      'schemaVersion', 'phase', 'requestId', 'questionId', 'modelJudgment',
      'judgeModelId', 'overallScore', 'dimensions',
    ])
    || value.responseContract.schemaVersion !== 'interview-coach-coach-guidance-judge-response/v1'
    || value.responseContract.phase !== 'coach_guidance'
    || value.responseContract.requestId !== value.requestId
    || value.responseContract.questionId !== value.questionId
    || value.responseContract.modelJudgment !== true
    || value.responseContract.judgeModelId !== 'string or null'
    || value.responseContract.overallScore !== 'number from 0 to 10'
    || !isRecord(value.responseContract.dimensions)
    || !exactKeys(value.responseContract.dimensions, [
      'relevance', 'practicalUsefulness', 'grounding', 'noInventedExperienceOrScriptedAnswer',
    ])
    || Object.values(value.responseContract.dimensions).some((shape) =>
      shape !== 'score, evidenceRefs, uncertainty, rationale')
    || !isRecord(value.context)
    || !exactKeys(value.context, ['role', 'company', 'stage', 'level'])
    || typeof value.context.role !== 'string'
    || !(value.context.company === null || typeof value.context.company === 'string')
    || typeof value.context.stage !== 'string'
    || !(value.context.level === null || typeof value.context.level === 'string')
    || !(value.roleBrief === null || isRecord(value.roleBrief))
    || !Array.isArray(value.sources)
    || value.sources.some((source) => !isRecord(source)
      || !exactKeys(source, ['id', 'title', 'url', 'urlHash', 'contentHash', 'text'])
      || Object.values(source).some((field) => typeof field !== 'string'))
    || !isRecord(value.question)
    || !exactKeys(value.question, ['id', 'text'])
    || value.question.id !== value.questionId
    || typeof value.question.text !== 'string' || !value.question.text
    || !Array.isArray(value.rubric) || value.rubric.length < 1 || value.rubric.length > 10
    || value.rubric.some((anchor) => !isRecord(anchor)
      || !exactKeys(anchor, ['id', 'label', 'coveredWhen', 'partialWhen'])
      || Object.values(anchor).some((field) => typeof field !== 'string'))
    || typeof value.guidance !== 'string' || value.guidance.length > 4_000) {
    throw new TypeError('Coach guidance judge request does not match coach guidance request v1.');
  }
}

function provenanceFields(value: Record<string, unknown>) {
  return [
    value.interviewId, value.requestId, value.evidenceRevision, value.bundleRevision,
    value.rubricVersion, value.roleVersion, value.skillVersion, value.promptVersion,
    value.schemaVersion,
  ];
}
