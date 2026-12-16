import { resolveJsonSchema, validateJsonValue } from "./schema.ts";
import {
  DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION,
  MAX_FOLLOW_UPS_PER_QUESTION,
  packetFieldMatches,
} from "./types.ts";
import type {
  AgentAdapters,
  AgentBundle,
  AgentErrorCode,
  AgentIssue,
  AgentMetadata,
  AgentOperation,
  AgentOutcome,
  AnswerHistoryContext,
  AssessInput,
  Assessment,
  CoachingReview,
  CoachReviewInput,
  CoachingContext,
  InterviewAgent,
  Observation,
  ObservationProvenance,
  ObserveResult,
  OperationCorrelation,
  PrepareInput,
  PreparedInterview,
  PracticeQuestion,
  ProbePolicy,
  PrivateExcerpt,
  PublicInterviewContext,
  QuestionPlan,
  QuestionPreparationInput,
  ResearchInput,
  ResearchResult,
  RoleBrief,
  ResponsesRequest,
  RubricAnchor,
  SourceExcerpt,
  SubmittedTurn,
} from "./types.ts";
import {
  spokenVoice,
  spokenCorrectionIssue,
  spokenOutputIssue,
} from "./spoken-output.ts";
import { questionDiversityIssue } from "./question-diversity.ts";

const MAX_LINKS = 10;
export const MAX_TOTAL_CHARACTERS = 24_000;
export const MAX_EXCERPT_CHARACTERS = 12_000;
const MAX_CANDIDATE_CHARACTERS = 10 * 250_000;
const MAX_QUESTIONS = 20;
const MAX_MODEL_INPUT_CHARACTERS = 60_000;
const MAX_MODEL_OUTPUT_CHARACTERS = 100_000;
const PREPARE_CLAIM_GROUPS = ["employerClaims", "frameworkClaims", "suppliedClaims"] as const;
const MIN_PREPARE_QUOTE_CHARACTERS = 160;

function normalizedQuestionText(text: string) {
  return text.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

const OUTPUT_LIMITS: Readonly<Record<AgentOperation, number>> = {
  research: 2200,
  prepare: 2200,
  proposeProbe: 500,
  observe: 1400,
  review: 1200,
};

export class AgentAdapterError extends Error {
  readonly code: AgentErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(
    code: AgentErrorCode,
    messageOrRetryable: string | boolean,
    retryable?: boolean,
    retryAfterMs?: number,
  ) {
    super(typeof messageOrRetryable === "string" ? messageOrRetryable : code);
    this.name = "AgentAdapterError";
    this.code = code;
    this.retryable =
      typeof messageOrRetryable === "boolean" ? messageOrRetryable : retryable ?? false;
    this.retryAfterMs = retryAfterMs;
  }
}

interface ModelValue {
  value: unknown;
  metadata: AgentMetadata;
  warnings: AgentIssue[];
}

interface NormalizedResearchInput {
  interviewId: string;
  requestId: string;
  publicContext: PublicInterviewContext;
  evidenceRevision: string;
  interviewType: string | null;
  level: string | null;
  questionCount: number;
  publicLinks: string[];
  privateExcerpts: PrivateExcerpt[];
}

export function createAgent(
  adapters: AgentAdapters,
  bundle: AgentBundle,
  outputCorrection?: ResponsesRequest["outputCorrection"],
): InterviewAgent {
  const interviewer = {
    research: (input: ResearchInput) => research(input),
    prepare: (input: QuestionPreparationInput) => prepareQuestions(input),
    proposeProbe: (
      turn: SubmittedTurn,
      allowedAnchorIds: readonly string[],
      policy?: ProbePolicy,
      answerHistory?: AnswerHistoryContext,
    ) => proposeProbe(turn, allowedAnchorIds, policy, answerHistory),
  };
  const coach = {
    observe,
    review: (input: CoachReviewInput) => review(input),
  };

  return {
    interviewer,
    coach,
    prepare: prepareInterview,
    assess,
    review: legacyReview,
  };

  async function research(input: ResearchInput): Promise<AgentOutcome<ResearchResult>> {
    const normalized = normalizeResearchInput(input);
    if (!normalized.ok) return normalized;

    const privateExcerpts = normalized.value.privateExcerpts;
    const privateCharacters = privateExcerpts.reduce((total, excerpt) => total + excerpt.text.length, 0);
    if (privateCharacters > MAX_CANDIDATE_CHARACTERS) {
      return failure("invalid_input", "Candidate excerpts exceed the research text limit.");
    }
    const candidateSources = await Promise.all(
      privateExcerpts.map(async (excerpt) => ({
        id: excerpt.id,
        label: excerpt.label,
        locator: excerpt.locator,
        text: excerpt.text,
        contentHash: await sha256(excerpt.text),
        ...(excerpt.extractionStatus ? { extractionStatus: excerpt.extractionStatus } : {}),
        ...(excerpt.extractionReason ? { extractionReason: excerpt.extractionReason } : {}),
      })),
    );
    const candidateIds = new Set<string>();
    for (const source of candidateSources) {
      if (candidateIds.has(source.id)) {
        return failure("invalid_input", "Evidence source IDs must be unique.");
      }
      candidateIds.add(source.id);
    }

    const correlation: OperationCorrelation = {
      operation: "research",
      interviewId: normalized.value.interviewId,
      requestId: normalized.value.requestId,
      bundleRevision: bundle.revision,
      evidenceRevision: normalized.value.evidenceRevision,
    };

    if (adapters.researchWithTools) {
      const reference = bundle.manifest.operations.research;
      const outputSchema = bundle.schemas[reference.outputSchema];
      const role = bundle.roles[reference.roleId];
      const skill = bundle.skills[reference.skillId];
      const promptVersion = bundle.promptVersions.research;
      const schemaVersion = bundle.schemaVersions.research;
      const baseMetadata: AgentMetadata = {
        operation: "research",
        roleId: role.id,
        roleVersion: role.roleVersion,
        skillId: skill.id,
        skillVersion: skill.skillVersion,
        promptVersion,
        schemaVersion,
        bundleVersion: bundle.bundleVersion,
        bundleRevision: bundle.revision,
        evidenceVersion: correlation.evidenceRevision,
        providerVersions: [],
        correlation,
      };
      try {
        const reply = await adapters.researchWithTools.research({
          operation: "research",
          roleId: role.id,
          roleVersion: role.roleVersion,
          skillId: skill.id,
          skillVersion: skill.skillVersion,
          promptVersion,
          schemaVersion,
          bundleVersion: bundle.bundleVersion,
          bundleRevision: bundle.revision,
          correlation,
          instructions: `${role.instructions}\n\n${skill.instructions}`,
          publicContext: normalized.value.publicContext,
          interviewType: normalized.value.interviewType,
          publicLinks: normalized.value.publicLinks,
          privateExcerpts,
          evidenceRevision: normalized.value.evidenceRevision,
          outputSchema: resolveJsonSchema(outputSchema),
        });
        if (typeof reply?.providerVersion !== "string" || !reply.providerVersion.trim()) {
          return failure("provider_unavailable", "The research tool adapter omitted its provider version.", true);
        }
        if (typeof reply.outputText !== "string" || reply.outputText.length > MAX_MODEL_OUTPUT_CHARACTERS) {
          return failure("invalid_output", "Research output exceeds the result size limit.");
        }
        let parsedValue: unknown;
        try {
          parsedValue = JSON.parse(reply.outputText);
        } catch {
          return failure("invalid_output", "The model returned malformed JSON.");
        }
        const outputIssue = validateJsonValue(parsedValue, outputSchema);
        if (outputIssue) return failure("invalid_output", outputIssue);
        const publicSources = await acceptToolSources(reply.sources, MAX_TOTAL_CHARACTERS, candidateIds);
        const evidence = [
          ...publicSources,
          ...candidateSources.map((source) => ({
            id: source.id,
            kind: "candidate_material" as const,
            title: source.label,
            locator: source.locator,
            text: source.text,
            contentHash: source.contentHash,
          })),
        ];
        const brief = validateResearchBrief(parsedValue, evidence);
        if (!brief.ok) return brief;
        const evidenceVersion = `sha256:${await sha256(JSON.stringify(evidence))}`;
        return success(
          {
            brief: brief.value,
            evidence: { revision: evidenceVersion, sources: evidence },
            sourceStatus: brief.value.sourceStatus,
          },
          { ...baseMetadata, providerVersions: [reply.providerVersion], evidenceVersion },
          reply.warnings ?? [],
        );
      } catch (error) {
        if (error instanceof AgentAdapterError) {
          return failure(error.code, error.message, error.retryable);
        }
        return failure("provider_unavailable", "The research tool adapter failed.", true);
      }
    }

    const requestInput = {
      publicContext: normalized.value.publicContext,
      ...(normalized.value.interviewType
        ? { interviewType: normalized.value.interviewType }
        : {}),
      publicLinks: normalized.value.publicLinks,
      candidateSources,
      evidenceRevision: normalized.value.evidenceRevision,
    };
    const model = await callModel("research", requestInput, correlation);
    if (!model.ok) return model;

    const brief = validateResearchBrief(
      model.value.value,
      candidateSources.map((source) => ({
        id: source.id,
        kind: "candidate_material" as const,
        title: source.label,
        locator: source.locator,
        text: source.text,
        contentHash: source.contentHash,
      })),
    );
    if (!brief.ok) return brief;

    const evidence = candidateSources.map((source) => ({
      id: source.id,
      kind: "candidate_material" as const,
      title: source.label,
      locator: source.locator,
      text: source.text,
      contentHash: source.contentHash,
    }));
    const evidenceVersion = `sha256:${await sha256(JSON.stringify(evidence))}`;
    return success(
      {
        brief: brief.value,
        evidence: { revision: evidenceVersion, sources: evidence },
        sourceStatus: brief.value.sourceStatus,
      },
      { ...model.value.metadata, evidenceVersion },
      model.value.warnings,
    );
  }

  async function prepareQuestions(
    input: QuestionPreparationInput,
  ): Promise<AgentOutcome<QuestionPlan>> {
    const interviewId = input?.interviewId;
    const requestId = input?.requestId;
    if (!isNonEmptyString(interviewId) || !isNonEmptyString(requestId)) {
      return failure("invalid_input", "Interview and request IDs are required.");
    }
    if (
      !isNonEmptyString(input.evidenceRevision) ||
      !isNonEmptyString(input.role) ||
      !Number.isInteger(input.questionCount) ||
      input.questionCount < 1 ||
      input.questionCount > MAX_QUESTIONS
    ) {
      return failure("invalid_input", "Question preparation settings are invalid.");
    }
    const briefIssue = validateBriefShape(input.brief);
    if (briefIssue) return failure("invalid_input", briefIssue);
    const previousQuestions = input.previousQuestions ?? [];
    if (
      !Array.isArray(previousQuestions) ||
      previousQuestions.length > 200 ||
      previousQuestions.some((question) =>
        !asRecord(question) ||
        !isNonEmptyString(question.id) ||
        !isNonEmptyString(question.text) ||
        question.id.length > 128 ||
        question.text.length > 1200)
    ) {
      return failure("invalid_input", "Previous question history is invalid.");
    }
    const previousIds = new Set(previousQuestions.map(({ id }) => id));
    const previousText = new Set(previousQuestions.map(({ text }) => normalizedQuestionText(text)));
    if (previousIds.size !== previousQuestions.length || previousText.size !== previousQuestions.length) {
      return failure("invalid_input", "Previous question IDs and text must be unique.");
    }
    const correlation: OperationCorrelation = {
      operation: "prepare",
      interviewId,
      requestId,
      bundleRevision: bundle.revision,
      evidenceRevision: input.evidenceRevision,
    };
    let modelInput = {
      role: input.role,
      ...(input.company?.trim() && bundle.schemas["prepare.input"].properties?.company
        ? { company: input.company.trim() }
        : {}),
      interviewType: input.interviewType ?? null,
      level: input.level ?? null,
      questionCount: input.questionCount,
      ...(input.mode && bundle.schemas["prepare.input"].properties?.mode ? { mode: input.mode } : {}),
      evidenceRevision: input.evidenceRevision,
      brief: input.brief,
      ...(previousQuestions.length > 0
        ? { previousQuestions: previousQuestions.map(({ id, text }) => ({ id, text })) }
        : {}),
    };
    try {
      modelInput = JSON.parse(JSON.stringify(modelInput)) as typeof modelInput;
    } catch {
      return failure("invalid_input", "Model input must contain bounded JSON data.");
    }
    // Validate before compaction so dropping claims cannot hide invalid input.
    const inputIssue = validateJsonValue(modelInput, bundle.schemas[bundle.manifest.operations.prepare.inputSchema]);
    if (inputIssue) return failure("invalid_input", inputIssue);
    boundPreparationBrief(modelInput);
    const model = await callModel("prepare", modelInput, correlation);
    if (!model.ok) return model;

    const output = asRecord(model.value.value);
    const questions = output?.questions;
    if (!Array.isArray(questions) || questions.length !== input.questionCount) {
      return failure("invalid_output", "The question count does not match the requested plan.");
    }
    const claimIds = new Set(PREPARE_CLAIM_GROUPS.flatMap((key) => modelInput.brief[key]?.map(({ id }) => id) ?? []));
    const competencies = new Set(modelInput.brief.competencies.map((item) => item.name));
    const questionIds = new Set<string>();
    const questionTexts = new Set<string>();
    const anchorIds = new Set<string>();
    for (const value of questions) {
      const question = asRecord(value);
      if (!question || typeof question.id !== "string" || questionIds.has(question.id)) {
        return failure("invalid_output", "Question IDs must be unique.");
      }
      questionIds.add(question.id);
      const questionText = typeof question.text === "string"
        ? normalizedQuestionText(question.text)
        : "";
      if (!questionText || questionTexts.has(questionText)) {
        return failure("invalid_output", "Question text must be unique.");
      }
      questionTexts.add(questionText);
      if (
        previousIds.has(question.id) ||
        previousText.has(questionText)
      ) {
        return failure("invalid_output", "Generated questions must not repeat previous questions.");
      }
      if (!Array.isArray(question.claimIds) || !Array.isArray(question.anchors)) {
        return failure("invalid_output", "Question references or anchors are malformed.");
      }
      if (
        question.claimIds.some((id) => typeof id !== "string" || !claimIds.has(id)) ||
        (question.claimIds.length === 0 && question.generic !== true) ||
        (question.claimIds.length > 0 && question.generic === true)
      ) {
        return failure("invalid_output", "Question evidence references or general labels are invalid.");
      }
      if (competencies.size && !competencies.has(String(question.competency))) {
        return failure("invalid_output", "A question names a competency outside the supplied brief.");
      }
      for (const anchorValue of question.anchors) {
        const anchor = asRecord(anchorValue);
        if (!anchor || typeof anchor.id !== "string" || anchorIds.has(anchor.id)) {
          return failure("invalid_output", "Rubric anchor IDs must be unique.");
        }
        anchorIds.add(anchor.id);
      }
    }

    const planQuestions = questions as PracticeQuestion[];
    const rubricVersion = `sha256:${await sha256(
      JSON.stringify(
        planQuestions.map(({ id, text, anchors }) => ({ id, text, anchors })),
      ),
    )}`;
    const plan = deepFreeze({
      questions: planQuestions,
      rubricVersion,
      evidenceRevision: input.evidenceRevision,
      bundleRevision: bundle.revision,
    });
    return success(
      plan,
      model.value.metadata,
      model.value.warnings,
    );
  }

  async function proposeProbe(
    submittedTurn: SubmittedTurn,
    allowedAnchorIds: readonly string[],
    policy: ProbePolicy = {
      followUpsUsed: 0,
      maxFollowUpsPerQuestion: DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION,
    },
    suppliedAnswerHistory?: AnswerHistoryContext,
  ): Promise<AgentOutcome<{ followUp: Assessment["followUp"] }>> {
    const snapshot = snapshotTurn(submittedTurn, bundle.revision);
    if (!snapshot.ok) return snapshot;
    const answerHistory = snapshotAnswerHistory(suppliedAnswerHistory, snapshot.value);
    if (!answerHistory.ok) return answerHistory;
    if (!Array.isArray(allowedAnchorIds) || allowedAnchorIds.length > 10) {
      return failure("invalid_input", "Allowed follow-up anchors are invalid.");
    }
    if (!Number.isInteger(policy?.followUpsUsed)
      || policy.followUpsUsed < 0
      || !Number.isInteger(policy?.maxFollowUpsPerQuestion)
      || policy.maxFollowUpsPerQuestion < 0
      || policy.maxFollowUpsPerQuestion > MAX_FOLLOW_UPS_PER_QUESTION
      || policy.followUpsUsed > policy.maxFollowUpsPerQuestion) {
      return failure("invalid_input", "The follow-up probe limit is invalid.");
    }
    const anchorIds = new Set(snapshot.value.rubric.map((anchor) => anchor.id));
    const allowed = [...allowedAnchorIds];
    if (
      new Set(allowed).size !== allowed.length ||
      allowed.some((id) => typeof id !== "string" || !anchorIds.has(id))
    ) {
      return failure("invalid_input", "Follow-up anchors must come from the frozen rubric.");
    }
    const correlation = turnCorrelation("proposeProbe", snapshot.value);
    if (policy.followUpsUsed >= policy.maxFollowUpsPerQuestion) {
      const role = bundle.roles.interviewer;
      const skill = bundle.skills.probe;
      const metadata: AgentMetadata = {
        operation: "proposeProbe",
        roleId: role.id,
        roleVersion: role.roleVersion,
        skillId: skill.id,
        skillVersion: skill.skillVersion,
        promptVersion: bundle.promptVersions.proposeProbe,
        schemaVersion: bundle.schemaVersions.proposeProbe,
        bundleVersion: bundle.bundleVersion,
        bundleRevision: bundle.revision,
        evidenceVersion: correlation.evidenceRevision,
        providerVersions: [],
        correlation,
      };
      return success({ followUp: null }, metadata);
    }
    const inputSchema = bundle.schemas[bundle.manifest.operations.proposeProbe.inputSchema];
    const inputProperties = asRecord(asRecord(inputSchema)?.properties) ?? {};
    const model = await callModel(
      "proposeProbe",
      {
        turn: turnForSchema(snapshot.value, inputSchema),
        allowedAnchorIds: allowed,
        ...(Object.hasOwn(inputProperties, "followUpPolicy")
          ? { followUpPolicy: policy }
          : {}),
        ...(Object.hasOwn(inputProperties, "answerHistory")
          ? { answerHistory: answerHistory.value }
          : {}),
      },
      correlation,
    );
    if (!model.ok) return model;
    const output = asRecord(model.value.value);
    const followUp = output?.followUp;
    if (followUp !== null) {
      const probe = asRecord(followUp);
      if (
        !probe ||
        typeof probe.anchorId !== "string" ||
        !allowed.includes(probe.anchorId) ||
        typeof probe.text !== "string" ||
        !probe.text.trim()
      ) {
        return failure("invalid_output", "The proposed follow-up must target one allowed rubric anchor.");
      }
    }
    return success(
      { followUp: followUp as Assessment["followUp"] },
      model.value.metadata,
      model.value.warnings,
    );
  }

  async function observe(
    submittedTurn: SubmittedTurn,
    suppliedAnswerHistory?: AnswerHistoryContext,
    coachingContext?: CoachingContext,
  ): Promise<AgentOutcome<ObserveResult>> {
    const snapshot = snapshotTurn(submittedTurn, bundle.revision);
    if (!snapshot.ok) return snapshot;
    const turn = snapshot.value;
    const answerHistory = snapshotAnswerHistory(suppliedAnswerHistory, turn);
    if (!answerHistory.ok) return answerHistory;
    const inputSchema = bundle.schemas[bundle.manifest.operations.observe.inputSchema];
    const inputProperties = asRecord(asRecord(inputSchema)?.properties) ?? {};
    const outputSchema = bundle.schemas[bundle.manifest.operations.observe.outputSchema];
    const outputProperties = asRecord(asRecord(outputSchema)?.properties) ?? {};
    const feedbackProperties = asRecord(asRecord(outputProperties.feedback)?.properties) ?? {};
    const supportsMissedOpportunities = Object.hasOwn(
      feedbackProperties,
      "missedOpportunities",
    );
    const model = await callModel(
      "observe",
      {
        turn: turnForSchema(turn, inputSchema),
        ...(Object.hasOwn(inputProperties, "answerHistory")
          ? { answerHistory: answerHistory.value }
          : {}),
        ...(coachingContext && Object.hasOwn(inputProperties, "coachingContext") ? { coachingContext } : {}),
      },
      turnCorrelation("observe", turn),
    );
    if (!model.ok) return model;
    const output = asRecord(model.value.value);
    const observationsValue = output?.observations;
    const feedbackValue = asRecord(output?.feedback);
    if (!Array.isArray(observationsValue) || !feedbackValue) {
      return failure("invalid_output", "Observation output is malformed.");
    }
    const expected = new Set(turn.rubric.map((anchor) => anchor.id));
    if (observationsValue.length !== expected.size) {
      return failure("invalid_output", "The Coach must observe every rubric anchor once.");
    }
    const seen = new Set<string>();
    const provenance = observationProvenance(turn, model.value.metadata);
    const observations: Observation[] = [];
    for (const item of observationsValue) {
      const value = asRecord(item);
      if (
        !value ||
        typeof value.anchorId !== "string" ||
        !expected.has(value.anchorId) ||
        seen.has(value.anchorId) ||
        typeof value.reason !== "string"
      ) {
        return failure("invalid_output", "Observation anchors must match the frozen rubric exactly.");
      }
      seen.add(value.anchorId);
      const quote = value.quote;
      const rating = value.rating;
      let quoteRange: Observation["quoteRange"] = null;
      if (rating === "covered" || rating === "partial") {
        if (typeof quote !== "string" || !quote || !turn.committedAnswer.text.includes(quote)) {
          return failure("invalid_output", "Observation quotes must be exact excerpts from the committed answer.");
        }
        const start = turn.committedAnswer.text.indexOf(quote);
        quoteRange = { start, end: start + quote.length };
      } else if (quote !== null) {
        return failure("invalid_output", "Missing or unassessed observations cannot include a quote.");
      }
      observations.push({
        id: `${turn.turnId}:${value.anchorId}`,
        answerId: turn.turnId,
        questionId: turn.question.id,
        anchorId: value.anchorId,
        rating: rating as Observation["rating"],
        quote: quote as string | null,
        quoteRange,
        reason: value.reason,
        provenance,
      });
    }
    const missedOpportunitiesValue = feedbackValue.missedOpportunities ?? (
      supportsMissedOpportunities ? undefined : []
    );
    if (!Array.isArray(missedOpportunitiesValue)
      || (supportsMissedOpportunities && !Object.hasOwn(
        feedbackValue,
        "missedOpportunities",
      ))) {
      return failure("invalid_output", "Coach missed opportunities are malformed.");
    }
    const availableClaims = new Set([
      ...(coachingContext?.employerClaims ?? []),
      ...(coachingContext?.frameworkClaims ?? []),
      ...(coachingContext?.stagePrepClaims ?? []),
    ].map(({ id }) => id));
    const ratings = new Map(observations.map(({ anchorId, rating }) => [anchorId, rating]));
    const missedOpportunities: NonNullable<
      ObserveResult["feedback"]["missedOpportunities"]
    > = [];
    const opportunityAnchors = new Set<string>();
    for (const item of missedOpportunitiesValue) {
      const opportunity = asRecord(item);
      if (!opportunity
        || typeof opportunity.anchorId !== "string"
        || opportunityAnchors.has(opportunity.anchorId)
        || !["missing", "partial"].includes(String(ratings.get(opportunity.anchorId)))
        || typeof opportunity.text !== "string"
        || !opportunity.text.trim()
        || (opportunity.claimId !== undefined
          && (typeof opportunity.claimId !== "string" || !availableClaims.has(opportunity.claimId)))) {
        return failure("invalid_output", "Coach missed opportunities must cite a missing or partial anchor and supplied claim.");
      }
      opportunityAnchors.add(opportunity.anchorId);
      missedOpportunities.push({
        anchorId: opportunity.anchorId,
        text: opportunity.text.trim(),
        ...(opportunity.claimId ? { claimId: opportunity.claimId } : {}),
      });
    }
    const answerStructure = normalizeAnswerStructure(feedbackValue.answerStructure, expected);
    const rewrite = groundedAnswerRewrite(feedbackValue.rewrite, turn.committedAnswer.text, observations);
    const result = {
      observations,
      feedback: {
        strength: feedbackValue.strength as string | null,
        improvement: feedbackValue.improvement as string | null,
        missedOpportunities,
        answerStructure,
        rewrite,
      },
    };
    return success(result, model.value.metadata, model.value.warnings);
  }

  async function review(input: CoachReviewInput): Promise<AgentOutcome<CoachingReview>> {
    if (
      !isNonEmptyString(input?.interviewId) ||
      !isNonEmptyString(input?.requestId) ||
      !isNonEmptyString(input?.bundleRevision) ||
      !isNonEmptyString(input?.evidenceRevision) ||
      !isNonEmptyString(input?.rubricVersion) ||
      !Array.isArray(input.observations) ||
      input.observations.length === 0
    ) {
      return failure("invalid_input", "Review requires observations and complete provenance.");
    }
    if (input.bundleRevision !== bundle.revision) {
      return failure("invalid_input", "Review observations use a stale agent bundle.");
    }
    const observationIds = new Set<string>();
    for (const observation of input.observations) {
      const provenance = observation?.provenance;
      if (
        !provenance ||
        provenance.operation !== "observe" ||
        provenance.roleId !== "coach" ||
        provenance.skillId !== "observe" ||
        provenance.interviewId !== input.interviewId ||
        !isNonEmptyString(provenance.requestId) ||
        provenance.evidenceRevision !== input.evidenceRevision ||
        provenance.bundleRevision !== input.bundleRevision ||
        provenance.rubricVersion !== input.rubricVersion ||
        provenance.roleVersion !== bundle.roles.coach.roleVersion ||
        provenance.skillVersion !== bundle.skills.observe.skillVersion ||
        provenance.promptVersion !== bundle.promptVersions.observe ||
        provenance.schemaVersion !== bundle.schemaVersions.observe ||
        observation.answerId !== provenance.turnId ||
        observationIds.has(observation.id)
      ) {
        return failure("invalid_input", "Review observations have mixed or stale provenance.");
      }
      observationIds.add(observation.id);
    }

    const correlation: OperationCorrelation = {
      operation: "review",
      interviewId: input.interviewId,
      requestId: input.requestId,
      bundleRevision: bundle.revision,
      evidenceRevision: input.evidenceRevision,
      rubricVersion: input.rubricVersion,
    };
    const inputSchema = bundle.schemas[bundle.manifest.operations.review.inputSchema];
    const inputProperties = asRecord(inputSchema.properties) ?? {};
    const model = await callModel("review", {
      interviewId: input.interviewId,
      evidenceRevision: input.evidenceRevision,
      bundleRevision: input.bundleRevision,
      rubricVersion: input.rubricVersion,
      observations: input.observations,
      ...(input.committedAnswers && Object.hasOwn(inputProperties, "committedAnswers")
        ? { committedAnswers: input.committedAnswers }
        : {}),
      ...(input.coachingContext && Object.hasOwn(inputProperties, "coachingContext")
        ? { coachingContext: input.coachingContext } : {}),
    }, correlation);
    if (!model.ok) return model;

    const output = asRecord(model.value.value);
    if (!output) return failure("invalid_output", "Review output is malformed.");
    const reviewValue = {
      ...(output as unknown as CoachingReview),
      rewrites: Array.isArray(output.rewrites) ? output.rewrites : [],
    } as CoachingReview;
    const observationsById = new Map(input.observations.map((observation) =>
      [observation.id, observation]));
    const answersById = new Map((input.committedAnswers ?? []).map((answer) =>
      [answer.turnId, answer]));
    for (const category of [reviewValue.keep, reviewValue.change, reviewValue.exercise]) {
      for (const point of category) {
        if (!Array.isArray(point.observationIds) || point.observationIds.length === 0) {
          return failure("invalid_output", "Every coaching point must cite distinct saved observations.");
        }
        const cited = new Set<string>();
        for (const id of point.observationIds) {
          if (!observationIds.has(id) || cited.has(id)) {
            return failure("invalid_output", "Every coaching point must cite distinct saved observations.");
          }
          cited.add(id);
        }
        if (/\b(?:hire|hiring|reject(?:ed)? this candidate|recommend(?:ation)? to hire)\b/i.test(point.text)) {
          return failure("invalid_output", "Final review must not make hiring judgments.");
        }
        if (/\b(?:the candidate should say|answer with|respond by saying)\b/i.test(point.text)) {
          return failure("invalid_output", "Final review must not fabricate an interview answer.");
        }
      }
      for (const rewrite of reviewValue.rewrites ?? []) {
        const answer = answersById.get(rewrite.answerId);
        const citedObservations = rewrite.observationIds.map((id) => observationsById.get(id));
        if (!answer || answer.question.id !== rewrite.questionId
          || rewrite.observationIds.length === 0
          || citedObservations.some((observation) =>
            !observation
            || observation.answerId !== answer.turnId
            || observation.questionId !== answer.question.id
            || observation.provenance.answerVersion !== answer.committedAnswer.version)
          || /\b(?:hire|hiring|reject(?:ed)? this candidate|recommend(?:ation)? to hire)\b/i.test(rewrite.text)
          || rewrite.evidenceSpans.length === 0
          || rewrite.evidenceSpans.some(({ start, end, quote }) =>
            start < 0 || end <= start
            || end > answer.committedAnswer.text.length
            || answer.committedAnswer.text.slice(start, end) !== quote)) {
          return failure("invalid_output", "A model rewrite must cite one current committed answer exactly.");
        }
      }
    }
    return success(reviewValue, model.value.metadata, model.value.warnings);
  }

  async function prepareInterview(input: PrepareInput): Promise<AgentOutcome<PreparedInterview>> {
    const researchResult = await research(input);
    if (!researchResult.ok) return researchResult;
    const prepared = await prepareQuestions({
      interviewId: input.interviewId ?? "interview",
      requestId: `${input.requestId ?? "prepare"}:questions`,
      evidenceRevision: researchResult.value.evidence.revision,
      role: input.publicContext.role,
      company: input.publicContext.company,
      interviewType: input.interviewType ?? researchResult.value.brief.stage ?? null,
      level: input.level ?? researchResult.value.brief.seniority,
      questionCount: input.questionCount ?? 5,
      brief: researchResult.value.brief,
      previousQuestions: [],
    });
    if (!prepared.ok) return prepared;
    return success(
      {
        brief: researchResult.value.brief,
        plan: prepared.value,
        evidence: researchResult.value.evidence,
        sourceStatus: researchResult.value.sourceStatus,
        operationMetadata: {
          research: researchResult.metadata,
          prepare: prepared.metadata,
        },
      },
      { ...prepared.metadata, evidenceVersion: researchResult.value.evidence.revision },
      [...researchResult.warnings, ...prepared.warnings],
    );
  }

  async function assess(input: AssessInput): Promise<AgentOutcome<Assessment>> {
    const turn = await legacySubmittedTurn(input, bundle);
    if (!turn.ok) return turn;
    const allowed = input.followUp.allowed ? input.followUp.allowedAnchorIds : [];
    const probe = await proposeProbe(turn.value, allowed, {
      followUpsUsed: input.followUp.baseFollowUps,
      maxFollowUpsPerQuestion: input.followUp.maxFollowUpsPerQuestion
        ?? DEFAULT_MAX_FOLLOW_UPS_PER_QUESTION,
    });
    if (!probe.ok) return probe;
    const coached = await observe(turn.value, undefined, input.coachingContext);
    if (!coached.ok) return coached;
    return success(
      {
        ...coached.value,
        followUp: probe.value.followUp,
        operationMetadata: {
          proposeProbe: probe.metadata,
          observe: coached.metadata,
        },
      },
      coached.metadata,
      [...probe.warnings, ...coached.warnings],
    );
  }

  async function legacyReview(input: {
    evidenceRevision: string;
    observations: readonly Observation[];
    coachingContext?: CoachingContext;
  }): Promise<AgentOutcome<CoachingReview>> {
    const first = input?.observations?.[0];
    if (!first?.provenance) {
      return failure("invalid_input", "Saved observations must include Coach provenance.");
    }
    return review({
      interviewId: first.provenance.interviewId,
      requestId: `legacy-review:${first.provenance.turnId}`,
      bundleRevision: bundle.revision,
      evidenceRevision: input.evidenceRevision,
      rubricVersion: first.provenance.rubricVersion,
      observations: input.observations,
      coachingContext: input.coachingContext,
    });
  }

  async function callModel(
    operation: AgentOperation,
    input: unknown,
    correlation: OperationCorrelation,
  ): Promise<AgentOutcome<ModelValue>> {
    const reference = bundle.manifest.operations[operation];
    const inputSchema = bundle.schemas[reference.inputSchema];
    const outputSchema = bundle.schemas[reference.outputSchema];
    let serializedInput: string;
    let inputSnapshot: unknown;
    try {
      serializedInput = JSON.stringify(input);
      if (!serializedInput || serializedInput.length > MAX_MODEL_INPUT_CHARACTERS) {
        return failure("invalid_input", "Model input exceeds the request size limit.");
      }
      inputSnapshot = JSON.parse(serializedInput);
    } catch {
      return failure("invalid_input", "Model input must contain bounded JSON data.");
    }
    const inputIssue = validateJsonValue(inputSnapshot, inputSchema);
    if (inputIssue) return failure("invalid_input", inputIssue);
    if (
      correlation.operation !== operation ||
      correlation.bundleRevision !== bundle.revision ||
      !isNonEmptyString(correlation.interviewId) ||
      !isNonEmptyString(correlation.requestId) ||
      !isNonEmptyString(correlation.evidenceRevision)
    ) {
      return failure("invalid_input", "Operation correlation does not match the pinned bundle.");
    }

    const role = bundle.roles[reference.roleId];
    const skill = bundle.skills[reference.skillId];
    const promptVersion = bundle.promptVersions[operation];
    const schemaVersion = bundle.schemaVersions[operation];
    const metadata: AgentMetadata = {
      operation,
      roleId: role.id,
      roleVersion: role.roleVersion,
      skillId: skill.id,
      skillVersion: skill.skillVersion,
      promptVersion,
      schemaVersion,
      bundleVersion: bundle.bundleVersion,
      bundleRevision: bundle.revision,
      evidenceVersion: correlation.evidenceRevision,
      providerVersions: [],
      correlation,
    };

    try {
      let styleCorrection = "";
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const reply = await adapters.responses.create({
          operation,
          roleId: role.id,
          roleVersion: role.roleVersion,
          skillId: skill.id,
          skillVersion: skill.skillVersion,
          promptVersion,
          schemaVersion,
          bundleVersion: bundle.bundleVersion,
          bundleRevision: bundle.revision,
          correlation,
          instructions: [
            role.instructions,
            skill.instructions,
            spokenVoice(operation),
            outputCorrection?.qualityInstructions,
            styleCorrection,
          ].filter(Boolean).join("\n\n"),
          input: serializedInput,
          text: {
            format: {
              type: "json_schema",
              name: operation,
              strict: true,
              schema: resolveJsonSchema(outputSchema),
            },
          },
          maxOutputTokens: OUTPUT_LIMITS[operation],
          store: false,
          ...(outputCorrection ? { outputCorrection } : {}),
        });
        if (
          typeof reply?.providerVersion !== "string" ||
          !reply.providerVersion.trim()
        ) {
          return failure("provider_unavailable", "The Responses adapter omitted its provider version.", true);
        }
        if (
          typeof reply.outputText !== "string" ||
          reply.outputText.length > MAX_MODEL_OUTPUT_CHARACTERS
        ) {
          return failure("invalid_output", "Responses output exceeds the result size limit.");
        }
        let value: unknown;
        try {
          value = JSON.parse(reply.outputText);
        } catch {
          return failure("invalid_output", "The model returned malformed JSON.");
        }
        const outputIssue = validateJsonValue(value, outputSchema);
        if (outputIssue) return failure("invalid_output", outputIssue);
        const brief = operation === "prepare" ? asRecord(asRecord(input)?.brief) : null;
        const spokenIssue = spokenOutputIssue(operation, value, schemaVersion,
          brief?.suppliedClaims as RoleBrief["suppliedClaims"] | undefined);
        const diversityIssue = spokenIssue ? null : questionDiversityIssue(operation, value, inputSnapshot);
        const styleIssue = spokenIssue ?? diversityIssue;
        if (styleIssue && attempt === 0 && !outputCorrection?.styleUsed && !outputCorrection?.qualityInstructions) {
          if (outputCorrection) outputCorrection.styleUsed = true;
          styleCorrection = spokenCorrectionIssue(operation, styleIssue);
          continue;
        }
        // A follow-up that still reuses an opening is dropped, like any repeated probe.
        if (diversityIssue && operation === "proposeProbe") value = { ...asRecord(value), followUp: null };
        else if (styleIssue) return failure("invalid_output", styleIssue);
        return success(
          {
            value,
            metadata: { ...metadata, providerVersions: [reply.providerVersion] },
            warnings: [],
          },
          { ...metadata, providerVersions: [reply.providerVersion] },
          [],
        );
      }
      return failure("invalid_output", "The model returned invalid spoken output.");
    } catch (error) {
      if (error instanceof AgentAdapterError) {
        return failure(error.code, error.message, error.retryable);
      }
      return failure("provider_unavailable", "The Responses adapter failed.", true);
    }
  }

  function failure<T = never>(
    code: AgentErrorCode,
    message: string,
    retryable = false,
  ): AgentOutcome<T> {
    return { ok: false, error: issue(code, message, retryable) };
  }
}

function success<T>(
  value: T,
  metadata: AgentMetadata,
  warnings: readonly AgentIssue[],
): AgentOutcome<T> {
  return { ok: true, value, metadata, warnings };
}

function issue(code: AgentErrorCode, message: string, retryable: boolean): AgentIssue {
  return { code, message, retryable };
}

function normalizeResearchInput(
  input: ResearchInput,
):
  | { ok: true; value: NormalizedResearchInput }
  | { ok: false; error: AgentIssue } {
  if (!input || typeof input !== "object" || !input.publicContext) {
    return { ok: false, error: issue("invalid_input", "Public company and role context are required.", false) };
  }
  const company = boundedText(input.publicContext.company, 200);
  const role = boundedText(input.publicContext.role, 200);
  if (!company || !role) {
    return { ok: false, error: issue("invalid_input", "Public company and role context are required.", false) };
  }
  if (!isNonEmptyString(input.evidenceRevision)) {
    return { ok: false, error: issue("invalid_input", "Evidence revision is required.", false) };
  }
  if (input.evidenceRevision.length > 128) {
    return { ok: false, error: issue("invalid_input", "Evidence revision is too long.", false) };
  }
  for (const [label, value] of [
    ["interview ID", input.interviewId],
    ["request ID", input.requestId],
  ] as const) {
    if (value !== undefined && (!isNonEmptyString(value) || value.length > 128)) {
      return { ok: false, error: issue("invalid_input", `${label} is invalid.`, false) };
    }
  }
  for (const [label, value] of [
    ["interview type", input.interviewType],
    ["level", input.level],
  ] as const) {
    if (value !== undefined && (typeof value !== "string" || value.length > 200)) {
      return { ok: false, error: issue("invalid_input", `${label} is invalid.`, false) };
    }
  }
  const publicLinks: string[] = [];
  if (input.publicLinks !== undefined) {
    if (!Array.isArray(input.publicLinks) || input.publicLinks.length > MAX_LINKS) {
      return { ok: false, error: issue("invalid_input", "Public links exceed the result limit.", false) };
    }
    for (const link of input.publicLinks) {
      if (!link || typeof link.url !== "string") {
        return { ok: false, error: issue("invalid_input", "A public link is malformed.", false) };
      }
      const url = httpsUrl(link.url);
      if (!url) return { ok: false, error: issue("invalid_input", "A public link must use HTTPS.", false) };
      publicLinks.push(url);
    }
  }
  if (input.privateExcerpts !== undefined && !Array.isArray(input.privateExcerpts)) {
    return { ok: false, error: issue("invalid_input", "Candidate excerpts must be a list.", false) };
  }
  if ((input.privateExcerpts?.length ?? 0) > 30) {
    return { ok: false, error: issue("invalid_input", "Candidate excerpt count exceeds the limit.", false) };
  }
  const questionCount = input.questionCount ?? 5;
  if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > MAX_QUESTIONS) {
    return { ok: false, error: issue("invalid_input", "Question count must be between 1 and 20.", false) };
  }
  const privateExcerpts = (input.privateExcerpts ?? []).map((excerpt) => {
    if (
      !excerpt ||
      !isNonEmptyString(excerpt.id) ||
      !isNonEmptyString(excerpt.label) ||
      !isNonEmptyString(excerpt.locator) ||
      excerpt.id.length > 128 ||
      excerpt.label.length > 300 ||
      excerpt.locator.length > 300 ||
      typeof excerpt.text !== "string" ||
      excerpt.text.length > 250_000
    ) {
      return undefined;
    }
    return {
      id: excerpt.id,
      label: excerpt.label,
      locator: excerpt.locator,
      text: excerpt.text,
      ...(excerpt.contentHash ? { contentHash: excerpt.contentHash } : {}),
      ...(excerpt.extractionStatus ? { extractionStatus: excerpt.extractionStatus } : {}),
      ...(excerpt.extractionReason ? { extractionReason: excerpt.extractionReason } : {}),
    };
  });
  if (privateExcerpts.some((excerpt) => !excerpt)) {
    return { ok: false, error: issue("invalid_input", "A candidate excerpt is invalid or too long.", false) };
  }
  return {
    ok: true,
    value: {
      interviewId: input.interviewId ?? crypto.randomUUID(),
      requestId: input.requestId ?? crypto.randomUUID(),
      publicContext: { company, role },
      evidenceRevision: input.evidenceRevision,
      interviewType: input.interviewType ?? null,
      level: input.level ?? null,
      questionCount,
      publicLinks,
      privateExcerpts: privateExcerpts as PrivateExcerpt[],
    },
  };
}

async function acceptToolSources(
  sources: unknown,
  characterLimit: number,
  reservedIds: ReadonlySet<string>,
): Promise<SourceExcerpt[]> {
  if (!Array.isArray(sources)) return [];
  const result: SourceExcerpt[] = [];
  const seenIds = new Set(reservedIds);
  let remaining = characterLimit;
  for (const source of sources.slice(0, 20)) {
    const url = httpsUrl(source?.url);
    const sourceText = typeof source?.text === "string" ? source.text : source?.content;
    if (
      !source ||
      typeof source.id !== "string" ||
      !isNonEmptyString(source.id) ||
      source.id.length > 128 ||
      seenIds.has(source.id) ||
      !url ||
      typeof sourceText !== "string" ||
      (source.title !== undefined && typeof source.title !== "string")
    ) {
      continue;
    }
    if (!sourceText.trim() || remaining <= 0) continue;
    const text = sourceText.slice(0, Math.min(MAX_EXCERPT_CHARACTERS, remaining));
    if (!text.trim()) continue;
    seenIds.add(source.id);
    remaining -= text.length;
    result.push({
      id: source.id,
      kind: "employer_public",
      title: (source.title || new URL(url).hostname).slice(0, 300),
      url,
      locator: url,
      text,
      contentHash: await sha256(text),
      ...(source.partial === true ? { partial: true as const } : {}),
      ...(source.partialReason === "deadline" ? { partialReason: "deadline" as const } : {}),
    });
  }
  return result;
}

function validateResearchBrief(
  value: unknown,
  sources: readonly SourceExcerpt[],
): { ok: true; value: RoleBrief } | { ok: false; error: AgentIssue } {
  const output = asRecord(value);
  if (!output) return invalidOutput("Research brief is malformed.");
  const sourceMap = new Map(sources.map((source) => [source.id, source]));
  const employerClaims = validateClaims(output.employerClaims, sourceMap, "employer_public");
  const frameworkClaims = validateClaims(output.frameworkClaims ?? [], sourceMap, "employer_public");
  const suppliedClaims = validateClaims(output.suppliedClaims, sourceMap, "candidate_material");
  if (!employerClaims || !frameworkClaims || !suppliedClaims) {
    return invalidOutput("A research claim cites a missing source or non-matching excerpt.");
  }
  const claims = [...employerClaims, ...frameworkClaims, ...suppliedClaims];
  const allClaimIds = new Set(claims.map((claim) => claim.id));
  if (allClaimIds.size !== claims.length) {
    return invalidOutput("Research claim IDs must be unique.");
  }
  const competencies = output.competencies as RoleBrief["competencies"];
  const experienceIds = new Set(suppliedClaims
    .filter(({ packetKind }) => packetKind === "candidate_experience")
    .map(({ id }) => id));
  if (
    competencies.some(
      (competency) =>
        competency.claimIds.some((claimId) => !allClaimIds.has(claimId)),
    )
  ) {
    return invalidOutput("A competency cites an unknown claim.");
  }
  if (competencies.some(({ claimIds }) => claimIds.some((id) => experienceIds.has(id)))) {
    return invalidOutput("A competency cites a candidate project. Use evidence about the stage or role.");
  }
  const status =
    claims.length > 0
      ? "grounded"
      : output.generalSuggestions.length > 0
        ? "general_only"
        : "missing_sources";
  if (output.sourceStatus !== status) {
    return invalidOutput("Research source status does not match its evidence.");
  }
  return {
    ok: true,
    value: {
      roleScope: output.roleScope as string,
      seniority: output.seniority as string,
      ...(typeof output.stage === "string" ? { stage: output.stage } : {}),
      competencies,
      employerClaims,
      ...(output.frameworkClaims !== undefined ? { frameworkClaims } : {}),
      suppliedClaims,
      generalSuggestions: output.generalSuggestions as RoleBrief["generalSuggestions"],
      gaps: output.gaps as string[],
      sourceStatus: status,
    },
  };
}

function normalizeQuoteCharacter(ch: string) {
  if (/[\u2018\u2019\u201B\u0060\u00B4]/.test(ch)) return "'";
  if (/[\u201C\u201D\u201F]/.test(ch)) return '"';
  if (/[\u2010-\u2015\u2212]/.test(ch)) return "-";
  const lower = ch.toLowerCase();
  return lower.length === 1 ? lower : ch;
}

function normalizeTextWithOffsets(text: string) {
  let normalized = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let pendingSpace: { start: number; end: number } | null = null;
  let index = 0;
  while (index < text.length) {
    if (/\s/.test(text[index])) {
      const start = index;
      while (index < text.length && /\s/.test(text[index])) index += 1;
      if (normalized.length > 0) pendingSpace = { start, end: index };
      continue;
    }
    if (pendingSpace) {
      normalized += " ";
      starts.push(pendingSpace.start);
      ends.push(pendingSpace.end);
      pendingSpace = null;
    }
    normalized += normalizeQuoteCharacter(text[index]);
    starts.push(index);
    ends.push(index + 1);
    index += 1;
  }
  return { normalized, starts, ends };
}

export function recoverCanonicalQuote(sourceText: string, quote: string): string | undefined {
  if (!quote.trim()) return undefined;
  if (sourceText.includes(quote)) return quote.length <= 2000 ? quote : undefined;
  const stripped = quote.trim()
    .replace(/^(?:\.\.\.|…)+\s*/, "")
    .replace(/\s*(?:\.\.\.|…)+$/, "");
  if (!stripped) return undefined;
  if (sourceText.includes(stripped)) return stripped.length <= 2000 ? stripped : undefined;
  const sourceNormalized = normalizeTextWithOffsets(sourceText);
  const quoteNormalized = normalizeTextWithOffsets(stripped).normalized;
  if (!quoteNormalized) return undefined;
  const matchIndex = sourceNormalized.normalized.indexOf(quoteNormalized);
  if (matchIndex < 0) return undefined;
  const origStart = sourceNormalized.starts[matchIndex];
  const origEnd = sourceNormalized.ends[matchIndex + quoteNormalized.length - 1];
  const canonical = sourceText.slice(origStart, origEnd);
  return canonical.length > 0 && canonical.length <= 2000 ? canonical : undefined;
}

function validateClaims(
  value: unknown,
  sources: ReadonlyMap<string, SourceExcerpt>,
  requiredKind: SourceExcerpt["kind"],
): RoleBrief["employerClaims"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = [];
  const claimIds = new Set<string>();
  for (const item of value) {
    const claim = asRecord(item);
    if (
      !claim ||
      typeof claim.id !== "string" ||
      claimIds.has(claim.id) ||
      typeof claim.sourceId !== "string" ||
      typeof claim.quote !== "string" ||
      ((claim.packetKind !== undefined || claim.packetField !== undefined)
        && (requiredKind !== "candidate_material" || !packetFieldMatches(claim.packetKind, claim.packetField)))
    ) {
      return undefined;
    }
    const source = sources.get(claim.sourceId);
    if (!source || source.kind !== requiredKind) {
      return undefined;
    }
    const canonicalQuote = recoverCanonicalQuote(source.text, claim.quote);
    if (!canonicalQuote) {
      return undefined;
    }
    claimIds.add(claim.id);
    result.push({
      id: claim.id,
      text: String(claim.text),
      sourceId: claim.sourceId,
      quote: canonicalQuote,
      ...(claim.packetKind !== undefined ? {
        packetKind: claim.packetKind as RoleBrief["suppliedClaims"][number]["packetKind"],
        packetField: claim.packetField as RoleBrief["suppliedClaims"][number]["packetField"],
      } : {}),
    });
  }
  return result;
}

function validateBriefShape(brief: RoleBrief): string | undefined {
  if (!brief || !Array.isArray(brief.employerClaims) || !Array.isArray(brief.suppliedClaims) ||
      (brief.frameworkClaims !== undefined && !Array.isArray(brief.frameworkClaims)) ||
      !Array.isArray(brief.competencies) || !Array.isArray(brief.generalSuggestions)) {
    return "Research brief is malformed.";
  }
  const ids = new Set([
    ...brief.employerClaims.map((claim) => claim.id),
    ...(brief.frameworkClaims ?? []).map((claim) => claim.id),
    ...brief.suppliedClaims.map((claim) => claim.id),
  ]);
  if (ids.size !== brief.employerClaims.length + (brief.frameworkClaims?.length ?? 0) + brief.suppliedClaims.length) {
    return "Research claim IDs must be unique.";
  }
  for (const competency of brief.competencies) {
    if (competency.claimIds.some((id: string) => !ids.has(id))) {
      return "Research brief contains an unknown claim reference.";
    }
  }
  return undefined;
}

function boundPreparationBrief(input: { brief: RoleBrief }): void {
  const { brief } = input;
  const original = { ...brief };
  const cited = new Set(brief.competencies.flatMap(({ claimIds }) => claimIds));
  const claims = PREPARE_CLAIM_GROUPS.flatMap((key) => (brief[key] ?? []).map((claim) => ({ key, claim })));
  const priority = ({ key, claim }: (typeof claims)[number]) => {
    if (cited.has(claim.id)) return 0;
    if (key !== "suppliedClaims" || claim.packetKind === "target_role"
      || (claim.packetKind === "stage_prep"
        && (claim.packetField === "answer_method" || claim.packetField === "evaluation_signal" || claim.packetField === "trap"))) return 1;
    return 2;
  };
  const seen = new Map<string, string>();
  const aliases = new Map<string, string>();
  const lowestFirst = claims.sort((a, b) => priority(a) - priority(b)).filter(({ claim }) => {
    const pair = JSON.stringify([claim.sourceId, claim.quote]);
    const kept = seen.get(pair);
    if (kept !== undefined) {
      aliases.set(claim.id, kept);
      return false;
    }
    seen.set(pair, claim.id);
    return true;
  }).reverse();
  const omitted = new Set(aliases.keys());
  const refreshBrief = () => {
    for (const key of PREPARE_CLAIM_GROUPS) {
      if (original[key]) brief[key] = original[key].filter(({ id }) => !omitted.has(id));
    }
    brief.competencies = original.competencies.map((competency) => ({
      ...competency,
      claimIds: [...new Set(competency.claimIds.map((id) => aliases.get(id) ?? id))]
        .filter((id) => !omitted.has(id)),
    }));
    if (omitted.size === claims.length) {
      brief.sourceStatus = brief.generalSuggestions.length ? "general_only" : "missing_sources";
    }
  };
  if (omitted.size) refreshBrief();

  let excess = JSON.stringify(input).length - MAX_MODEL_INPUT_CHARACTERS;
  for (const { claim } of lowestFirst) {
    if (excess <= 0) return;
    if (claim.quote.length <= MIN_PREPARE_QUOTE_CHARACTERS) continue;
    const quote = claim.quote.slice(0, Math.max(MIN_PREPARE_QUOTE_CHARACTERS, claim.quote.length - excess))
      .replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    if (!quote) continue;
    excess += JSON.stringify(quote).length - JSON.stringify(claim.quote).length;
    claim.quote = quote;
  }
  for (const { claim } of lowestFirst) {
    if (excess <= 0) return;
    omitted.add(claim.id);
    refreshBrief();
    // ponytail: remeasure after each drop; track field sizes if claim limits grow.
    excess = JSON.stringify(input).length - MAX_MODEL_INPUT_CHARACTERS;
  }
}

function snapshotTurn(
  turn: SubmittedTurn,
  expectedBundleRevision: string,
):
  | { ok: true; value: SubmittedTurn }
  | { ok: false; error: AgentIssue } {
  if (!turn || typeof turn !== "object") {
    return { ok: false, error: issue("invalid_input", "A submitted turn is required.", false) };
  }

  let snapshot: SubmittedTurn;
  try {
    snapshot = deepFreeze(JSON.parse(JSON.stringify(turn)) as SubmittedTurn);
  } catch {
    return { ok: false, error: issue("invalid_input", "Submitted turn must contain JSON data.", false) };
  }
  if (
    !isNonEmptyString(snapshot.interviewId) ||
    !isNonEmptyString(snapshot.turnId) ||
    !isNonEmptyString(snapshot.question?.id) ||
    !isNonEmptyString(snapshot.question?.text) ||
    !isNonEmptyString(snapshot.committedAnswer?.version) ||
    snapshot.committedAnswer.version.length > 128 ||
    typeof snapshot.committedAnswer?.text !== "string" ||
    snapshot.committedAnswer.text.length > MAX_EXCERPT_CHARACTERS ||
    snapshot.question.text.length > 1200 ||
    snapshot.interviewId.length > 128 ||
    snapshot.turnId.length > 128 ||
    snapshot.question.id.length > 128 ||
    snapshot.evidenceRevision.length > 128 ||
    (snapshot.mode !== undefined && !['interview', 'case', 'writing'].includes(snapshot.mode)) ||
    snapshot.bundleRevision.length > 128 ||
    snapshot.rubricVersion.length > 128 ||
    !isNonEmptyString(snapshot.evidenceRevision) ||
    snapshot.bundleRevision !== expectedBundleRevision ||
    !isNonEmptyString(snapshot.rubricVersion) ||
    !Array.isArray(snapshot.rubric) ||
    snapshot.rubric.length < 1 ||
    snapshot.rubric.length > 10
  ) {
    return { ok: false, error: issue("invalid_input", "Submitted turn is incomplete or stale.", false) };
  }
  if (snapshot.replacesTurn
    && (!isNonEmptyString(snapshot.replacesTurn.turnId)
      || !isNonEmptyString(snapshot.replacesTurn.answerVersion))) {
    return { ok: false, error: issue("invalid_input", "Submitted replacement identity is invalid.", false) };
  }
  if (snapshot.replacesTurn) {
    const { replacesTurn: _replacesTurn, ...modelTurn } = snapshot;
    snapshot = deepFreeze(modelTurn as SubmittedTurn);
  }
  const ids = new Set<string>();
  for (const anchor of snapshot.rubric) {
    if (
      !anchor ||
      !isNonEmptyString(anchor.id) ||
      !isNonEmptyString(anchor.label) ||
      !isNonEmptyString(anchor.coveredWhen) ||
      !isNonEmptyString(anchor.partialWhen) ||
      anchor.id.length > 128 ||
      anchor.label.length > 300 ||
      anchor.coveredWhen.length > 500 ||
      anchor.partialWhen.length > 500 ||
      ids.has(anchor.id)
    ) {
      return { ok: false, error: issue("invalid_input", "Submitted turn has an invalid frozen rubric.", false) };
    }
    ids.add(anchor.id);
  }
  return { ok: true, value: snapshot };
}

function turnForSchema(turn: SubmittedTurn, schema: JsonSchema): SubmittedTurn {
  const definitions = asRecord(schema.definitions);
  const submittedTurnSchema = asRecord(definitions?.submittedTurn);
  const properties = asRecord(submittedTurnSchema?.properties);
  if (properties && Object.hasOwn(properties, "mode")) return turn;
  const { mode: _mode, ...compatible } = turn;
  return compatible;
}

function snapshotAnswerHistory(
  context: AnswerHistoryContext | undefined,
  turn: SubmittedTurn,
): { ok: true; value: AnswerHistoryContext } | { ok: false; error: AgentIssue } {
  const value = context ?? {
    baseQuestion: turn.question,
    priorTurns: [],
  };
  if (!value
    || !isNonEmptyString(value.baseQuestion?.id)
    || value.baseQuestion.id.length > 128
    || !isNonEmptyString(value.baseQuestion?.text)
    || value.baseQuestion.text.length > 1200
    || !Array.isArray(value.priorTurns)
    || value.priorTurns.length > MAX_FOLLOW_UPS_PER_QUESTION) {
    return { ok: false, error: issue("invalid_input", "Answer history is invalid.", false) };
  }
  const priorTurns: AnswerHistoryContext["priorTurns"][number][] = [];
  for (const prior of value.priorTurns) {
    if (!prior
      || !isNonEmptyString(prior.question?.id)
      || prior.question.id.length > 128
      || !isNonEmptyString(prior.question?.text)
      || prior.question.text.length > 1200
      || typeof prior.answer !== "string"
      || !prior.answer.trim()
      || prior.answer.length > MAX_EXCERPT_CHARACTERS) {
      return { ok: false, error: issue("invalid_input", "Answer history contains an invalid prior turn.", false) };
    }
    priorTurns.push({
      question: { id: prior.question.id, text: prior.question.text },
      answer: prior.answer,
    });
  }
  return {
    ok: true,
    value: deepFreeze({
      baseQuestion: { id: value.baseQuestion.id, text: value.baseQuestion.text },
      priorTurns,
    }),
  };
}

async function legacySubmittedTurn(
  input: AssessInput,
  bundle: AgentBundle,
): Promise<{ ok: true; value: SubmittedTurn } | { ok: false; error: AgentIssue }> {
  if (
    !input ||
    !isNonEmptyString(input.evidenceRevision) ||
    !input.question ||
    !input.answer ||
    !input.followUp
  ) {
    return { ok: false, error: issue("invalid_input", "Assessment inputs are incomplete.", false) };
  }
  const rubricVersion = input.rubricVersion ??
    `sha256:${await sha256(JSON.stringify({
      id: input.question.id,
      text: input.question.text,
      anchors: input.question.anchors,
    }))}`;
  const turn: SubmittedTurn = {
    interviewId: input.interviewId ?? "legacy-interview",
    turnId: input.answer.id,
    question: { id: input.question.id, text: input.question.text },
    rubric: input.question.anchors,
    committedAnswer: { version: input.answer.version, text: input.answer.text },
    evidenceRevision: input.evidenceRevision,
    bundleRevision: bundle.revision,
    rubricVersion,
  };
  return { ok: true, value: turn };
}

function turnCorrelation(
  operation: "proposeProbe" | "observe",
  turn: SubmittedTurn,
): OperationCorrelation {
  return {
    operation,
    interviewId: turn.interviewId,
    requestId: `${operation}:${turn.turnId}:${turn.committedAnswer.version}`,
    bundleRevision: turn.bundleRevision,
    evidenceRevision: turn.evidenceRevision,
    turnId: turn.turnId,
    answerVersion: turn.committedAnswer.version,
    rubricVersion: turn.rubricVersion,
  };
}

function observationProvenance(
  turn: SubmittedTurn,
  metadata: AgentMetadata,
): ObservationProvenance {
  return {
    operation: "observe",
    interviewId: turn.interviewId,
    requestId: metadata.correlation.requestId,
    turnId: turn.turnId,
    answerVersion: turn.committedAnswer.version,
    evidenceRevision: turn.evidenceRevision,
    bundleRevision: turn.bundleRevision,
    rubricVersion: turn.rubricVersion,
    roleId: "coach",
    roleVersion: metadata.roleVersion,
    skillId: "observe",
    skillVersion: metadata.skillVersion,
    promptVersion: metadata.promptVersion,
    schemaVersion: metadata.schemaVersion,
  };
}

const HIRING_JUDGMENT = /\b(?:hire|hiring|reject(?:ed)? this candidate|recommend(?:ation)? to hire)\b/i;
const REWRITE_PLACEHOLDER = /\[add\b[^[\]]*\]/gi;
// 30–60 seconds of speech.
const MIN_REWRITE_WORDS = 80;
const MAX_REWRITE_WORDS = 160;
// The only words a rewrite adds around the candidate's own words. Negations
// and intensifiers are left out because they change what the answer claims.
const REWRITE_FRAMING_WORDS = new Set((
  "a an the and or but so because then next first second third finally also as at by for from in "
  + "into of on to with about after before during when while which who that this these those it its "
  + "i i'm i've i'd me my we our us you your they them their he she his her was were is are am be been "
  + "being have has had do did does will would could should can if than there here what how why one each "
  + "both situation context task goal action step result outcome impact reason tradeoff lesson example "
  + "problem challenge constraint approach role time"
).split(" "));
const REWRITE_CLAUSE_BREAK = /[.!?;:,()"“”—–]|\s-\s|\b(?:and|but|so|because|which|then|while|when|after|before)\b/i;

function normalizeAnswerStructure(
  value: unknown,
  anchorIds: ReadonlySet<string>,
): NonNullable<ObserveResult["feedback"]["answerStructure"]> {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const steps: { anchorId: string; text: string }[] = [];
  for (const item of value) {
    const step = asRecord(item);
    const text = boundedText(step?.text, 600);
    if (!step || typeof step.anchorId !== "string" || !anchorIds.has(step.anchorId)
      || seen.has(step.anchorId) || !text) continue;
    seen.add(step.anchorId);
    steps.push({ anchorId: step.anchorId, text });
  }
  return steps.slice(0, 10);
}

function numericTokens(text: string): string[] {
  return (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((token) => token.replace(/,/g, ""));
}

function rewriteWords(text: string): string[] {
  return (text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu) ?? []);
}

function groundingWord(word: string): string {
  const base = word.replace(/'s$/, "");
  return base.length > 3 && base.endsWith("s") && !base.endsWith("ss") ? base.slice(0, -1) : base;
}

// Each clause outside an `[add …]` blank must restate one cited excerpt: every
// word that is not plain framing has to come from that excerpt. New names,
// numbers, outcomes, and negations therefore fail. Blanks must not carry names
// or numbers the answer lacks.
function isGroundedRewrite(text: string, answer: string, quotes: readonly string[]): boolean {
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words < MIN_REWRITE_WORDS || words > MAX_REWRITE_WORDS) return false;
  if (HIRING_JUDGMENT.test(text) && !HIRING_JUDGMENT.test(answer)) return false;
  const citedNumbers = new Set(quotes.flatMap(numericTokens));
  if (numericTokens(text).some((token) => !citedNumbers.has(token))) return false;
  const blanks = text.match(REWRITE_PLACEHOLDER) ?? [];
  if (blanks.some((blank) => (blank.replace(/^\[add\b/i, "").match(/\b[A-Z][\p{L}'’-]*/gu) ?? [])
    .some((name) => !/^I(?:['’]\p{L}+)?$/u.test(name) && !answer.includes(name)))) return false;
  const outsideBlanks = text.replace(REWRITE_PLACEHOLDER, " | ");
  if (/[[\]]/.test(outsideBlanks)) return false;
  const citedWords = quotes.map((quote) => new Set(rewriteWords(quote).map(groundingWord)));
  let factualClauses = 0;
  for (const clause of outsideBlanks.split("|").flatMap((part) => part.split(REWRITE_CLAUSE_BREAK))) {
    const claims = rewriteWords(clause).filter((word) => !REWRITE_FRAMING_WORDS.has(word)).map(groundingWord);
    if (!claims.length) continue;
    if (!citedWords.some((cited) => claims.every((word) => cited.has(word)))) return false;
    factualClauses += 1;
  }
  return factualClauses > 0;
}

// Drops, rather than rejects, a rewrite that does not use facts from this answer so
// the rest of the feedback still reaches the candidate.
function groundedAnswerRewrite(
  value: unknown,
  answer: string,
  observations: readonly Observation[],
): ObserveResult["feedback"]["rewrite"] {
  const rewrite = asRecord(value);
  const text = boundedText(rewrite?.text, 1500);
  if (!rewrite || !text || !Array.isArray(rewrite.evidenceQuotes)
    || !observations.some(({ rating }) => rating === "covered" || rating === "partial")) return null;
  const evidenceSpans: { start: number; end: number; quote: string }[] = [];
  for (const quote of rewrite.evidenceQuotes) {
    if (typeof quote !== "string" || !quote.trim()) return null;
    const start = answer.indexOf(quote);
    if (start < 0) return null;
    if (evidenceSpans.some((span) => span.start === start && span.quote === quote)) continue;
    evidenceSpans.push({ start, end: start + quote.length, quote });
  }
  return evidenceSpans.length && isGroundedRewrite(text, answer, evidenceSpans.map(({ quote }) => quote))
    ? { text, evidenceSpans }
    : null;
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function boundedText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text && text.length <= maxLength ? text : undefined;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function invalidOutput(message: string): { ok: false; error: AgentIssue } {
  return { ok: false, error: issue("invalid_output", message, false) };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
