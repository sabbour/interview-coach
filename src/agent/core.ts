import { isIP } from "node:net";
import { getDomain } from "tldts";
import { resolveJsonSchema, validateJsonValue } from "./schema.ts";
import type {
  AgentAdapters,
  AgentBundle,
  AgentErrorCode,
  AgentIssue,
  AgentMetadata,
  AgentOperation,
  AgentOutcome,
  AssessInput,
  Assessment,
  CoachingReview,
  CoachReviewInput,
  InterviewAgent,
  Observation,
  ObservationProvenance,
  ObserveResult,
  OperationCorrelation,
  PrepareInput,
  PreparedInterview,
  PracticeQuestion,
  PrivateExcerpt,
  PublicDiscoveryInput,
  PublicInterviewContext,
  PublicPage,
  PublicReadInput,
  QuestionPlan,
  QuestionPreparationInput,
  ResearchInput,
  ResearchResult,
  RoleBrief,
  RubricAnchor,
  SourceExcerpt,
  SubmittedTurn,
  ToolPublicPage,
} from "./types.ts";

const MAX_DOMAINS = 20;
const MAX_RESULTS = 5;
const MAX_LINKS = 10;
const MAX_PAGES = 6;
const MAX_TOTAL_CHARACTERS = 24_000;
const MAX_EXCERPT_CHARACTERS = 12_000;
const MAX_QUESTIONS = 20;
const MAX_MODEL_INPUT_CHARACTERS = 60_000;
const MAX_MODEL_OUTPUT_CHARACTERS = 100_000;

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

  constructor(
    code: AgentErrorCode,
    messageOrRetryable: string | boolean,
    retryable?: boolean,
  ) {
    super(typeof messageOrRetryable === "string" ? messageOrRetryable : code);
    this.name = "AgentAdapterError";
    this.code = code;
    this.retryable =
      typeof messageOrRetryable === "boolean" ? messageOrRetryable : retryable ?? false;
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
  approvedDomains: string[];
  evidenceRevision: string;
  interviewType: string | null;
  level: string | null;
  questionCount: number;
  publicLinks: string[];
  privateExcerpts: PrivateExcerpt[];
}

export function createAgent(adapters: AgentAdapters, bundle: AgentBundle): InterviewAgent {
  const interviewer = {
    research: (input: ResearchInput) => research(input),
    prepare: (input: QuestionPreparationInput) => prepareQuestions(input),
    proposeProbe: (turn: SubmittedTurn, allowedAnchorIds: readonly string[]) =>
      proposeProbe(turn, allowedAnchorIds),
  };
  const coach = {
    observe: (turn: SubmittedTurn) => observe(turn),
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

    const warnings: AgentIssue[] = [];
    const allowedHosts = normalized.value.approvedDomains;
    const privateExcerpts = normalized.value.privateExcerpts;
    const privateCharacters = privateExcerpts.reduce((total, excerpt) => total + excerpt.text.length, 0);
    if (privateCharacters > MAX_TOTAL_CHARACTERS) {
      return failure("invalid_input", "Candidate excerpts exceed the research text limit.");
    }
    const sourceLinks: string[] = [];
    const seenLinks = new Set<string>();

    for (const link of normalized.value.publicLinks) {
      const accepted = approvedUrl(link, allowedHosts);
      if (!accepted) {
        return failure("invalid_input", "A supplied public link is not on an approved HTTPS domain.");
      }
      addLink(accepted, sourceLinks, seenLinks);
    }

    if (adapters.discovery && allowedHosts.length > 0 && sourceLinks.length < MAX_LINKS) {
      const discoveryInput: PublicDiscoveryInput = {
        publicContext: normalized.value.publicContext,
        approvedDomains: [...allowedHosts],
        maxResults: MAX_RESULTS,
      };
      const toolIssue = validateToolInput(bundle, "public-discovery", discoveryInput);
      if (toolIssue) return failure("invalid_bundle", toolIssue);
      try {
        const candidates = await adapters.discovery.discover(discoveryInput);
        if (!Array.isArray(candidates)) {
          warnings.push(issue("source_unavailable", "Public discovery returned an invalid result.", true));
        } else {
          for (const candidate of candidates.slice(0, MAX_RESULTS)) {
            if (sourceLinks.length >= MAX_LINKS) break;
            if (typeof candidate !== "string") continue;
            const accepted = approvedUrl(candidate, allowedHosts);
            if (accepted) addLink(accepted, sourceLinks, seenLinks);
          }
          if (candidates.length > 0 && sourceLinks.length === 0) {
            warnings.push(issue("source_unavailable", "Discovery returned no approved public URLs.", false));
          }
        }
      } catch {
        warnings.push(issue("source_unavailable", "Public discovery is unavailable.", true));
      }
    }

    const publicSources: SourceExcerpt[] = [];
    const remainingPublicCharacters = MAX_TOTAL_CHARACTERS - privateCharacters;
    const candidateSources = await Promise.all(
      privateExcerpts.map(async (excerpt) => ({
        id: excerpt.id,
        label: excerpt.label,
        locator: excerpt.locator,
        text: excerpt.text,
        contentHash: await sha256(excerpt.text),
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
          approvedDomains: normalized.value.approvedDomains,
          publicLinks: sourceLinks,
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
        const toolSources = await acceptToolPages(
          reply.publicPages,
          remainingPublicCharacters,
          candidateIds,
        );
        publicSources.push(...toolSources);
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
          [...warnings, ...(reply.warnings ?? [])],
        );
      } catch (error) {
        if (error instanceof AgentAdapterError) {
          return failure(error.code, error.message, error.retryable);
        }
        return failure("provider_unavailable", "The research tool adapter failed.", true);
      }
    }

    if (sourceLinks.length && remainingPublicCharacters > 0) {
      const readerInput: PublicReadInput = {
        links: sourceLinks.map((url) => ({ url })),
        maxPages: MAX_PAGES,
        maxTotalCharacters: MAX_TOTAL_CHARACTERS,
      };
      const toolIssue = validateToolInput(bundle, "public-reader", readerInput);
      if (toolIssue) return failure("invalid_bundle", toolIssue);
      try {
        const pages = await adapters.reader.read(readerInput);
        if (!Array.isArray(pages)) {
          warnings.push(issue("source_unavailable", "The public reader returned an invalid result.", true));
        } else {
          const acceptedPages = await acceptPages(
            pages,
            sourceLinks,
            allowedHosts,
            remainingPublicCharacters,
          );
          publicSources.push(...acceptedPages);
          if (acceptedPages.length === 0) {
            warnings.push(issue("source_unavailable", "No approved public page content was available.", false));
          }
        }
      } catch {
        warnings.push(issue("source_unavailable", "Public pages could not be read.", true));
      }
    }

    const sourceIds = new Set<string>();
    for (const source of [...publicSources, ...candidateSources]) {
      if (sourceIds.has(source.id)) {
        return failure("invalid_input", "Evidence source IDs must be unique.");
      }
      sourceIds.add(source.id);
    }

    const requestInput = {
      publicContext: normalized.value.publicContext,
      approvedDomains: normalized.value.approvedDomains,
      publicSources: publicSources.map(({ id, url, title, locator, text, contentHash }) => ({
        id,
        url: url!,
        title,
        locator,
        text,
        contentHash,
      })),
      candidateSources,
      evidenceRevision: normalized.value.evidenceRevision,
    };
    const model = await callModel("research", requestInput, correlation);
    if (!model.ok) return model;

    const brief = validateResearchBrief(
      model.value.value,
      [...publicSources, ...candidateSources.map((source) => ({
        id: source.id,
        kind: "candidate_material" as const,
        title: source.label,
        locator: source.locator,
        text: source.text,
        contentHash: source.contentHash,
      }))],
    );
    if (!brief.ok) return brief;

    const evidence = [...publicSources, ...candidateSources.map((source) => ({
      id: source.id,
      kind: "candidate_material" as const,
      title: source.label,
      locator: source.locator,
      text: source.text,
      contentHash: source.contentHash,
    }))];
    const evidenceVersion = `sha256:${await sha256(JSON.stringify(evidence))}`;
    return success(
      {
        brief: brief.value,
        evidence: { revision: evidenceVersion, sources: evidence },
        sourceStatus: brief.value.sourceStatus,
      },
      { ...model.value.metadata, evidenceVersion },
      [...warnings, ...model.value.warnings],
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
    const modelInput = {
      role: input.role,
      interviewType: input.interviewType ?? null,
      level: input.level ?? null,
      questionCount: input.questionCount,
      evidenceRevision: input.evidenceRevision,
      brief: input.brief,
      ...(previousQuestions.length > 0
        ? { previousQuestions: previousQuestions.map(({ id, text }) => ({ id, text })) }
        : {}),
    };
    const model = await callModel("prepare", modelInput, correlation);
    if (!model.ok) return model;

    const output = asRecord(model.value.value);
    const questions = output?.questions;
    if (!Array.isArray(questions) || questions.length !== input.questionCount) {
      return failure("invalid_output", "The question count does not match the requested plan.");
    }
    const claimIds = new Set([
      ...input.brief.employerClaims.map((claim) => claim.id),
      ...(input.brief.frameworkClaims ?? []).map((claim) => claim.id),
      ...input.brief.suppliedClaims.map((claim) => claim.id),
    ]);
    const competencies = new Set(input.brief.competencies.map((item) => item.name));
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
  ): Promise<AgentOutcome<{ followUp: Assessment["followUp"] }>> {
    const snapshot = snapshotTurn(submittedTurn, bundle.revision);
    if (!snapshot.ok) return snapshot;
    if (!Array.isArray(allowedAnchorIds) || allowedAnchorIds.length > 10) {
      return failure("invalid_input", "Allowed follow-up anchors are invalid.");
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
    const model = await callModel(
      "proposeProbe",
      { turn: snapshot.value, allowedAnchorIds: allowed },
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
  ): Promise<AgentOutcome<ObserveResult>> {
    const snapshot = snapshotTurn(submittedTurn, bundle.revision);
    if (!snapshot.ok) return snapshot;
    const turn = snapshot.value;
    const model = await callModel("observe", { turn }, turnCorrelation("observe", turn));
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
    const result = {
      observations,
      feedback: {
        strength: feedbackValue.strength as string | null,
        improvement: feedbackValue.improvement as string | null,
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
    const model = await callModel("review", {
      interviewId: input.interviewId,
      evidenceRevision: input.evidenceRevision,
      bundleRevision: input.bundleRevision,
      rubricVersion: input.rubricVersion,
      observations: input.observations,
    }, correlation);
    if (!model.ok) return model;

    const output = asRecord(model.value.value);
    if (!output) return failure("invalid_output", "Review output is malformed.");
    const reviewValue = output as unknown as CoachingReview;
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
      interviewType: input.interviewType ?? null,
      level: input.level ?? null,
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
    const probe = await proposeProbe(turn.value, allowed);
    if (!probe.ok) return probe;
    const coached = await observe(turn.value);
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
        instructions: `${role.instructions}\n\n${skill.instructions}`,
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
      return success(
        {
          value,
          metadata: { ...metadata, providerVersions: [reply.providerVersion] },
          warnings: [],
        },
        { ...metadata, providerVersions: [reply.providerVersion] },
        [],
      );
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
  if (!Array.isArray(input.approvedDomains) || input.approvedDomains.length > MAX_DOMAINS) {
    return { ok: false, error: issue("invalid_input", "Provide up to 20 approved domains.", false) };
  }
  const approvedDomains: string[] = [];
  for (const domain of input.approvedDomains) {
    const host = normalizeDomain(domain);
    if (!host) return { ok: false, error: issue("invalid_input", "An approved domain is invalid.", false) };
    if (!approvedDomains.includes(host)) approvedDomains.push(host);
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
      publicLinks.push(link.url);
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
      excerpt.text.length > MAX_EXCERPT_CHARACTERS
    ) {
      return undefined;
    }
    return {
      id: excerpt.id,
      label: excerpt.label,
      locator: excerpt.locator,
      text: excerpt.text,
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
      approvedDomains,
      evidenceRevision: input.evidenceRevision,
      interviewType: input.interviewType ?? null,
      level: input.level ?? null,
      questionCount,
      publicLinks,
      privateExcerpts: privateExcerpts as PrivateExcerpt[],
    },
  };
}

async function acceptPages(
  pages: readonly PublicPage[],
  requestedLinks: readonly string[],
  approvedDomains: readonly string[],
  characterLimit: number,
): Promise<SourceExcerpt[]> {
  if (!Array.isArray(pages)) return [];
  const requested = new Set(requestedLinks);
  const result: SourceExcerpt[] = [];
  let remaining = characterLimit;
  for (const page of pages.slice(0, MAX_PAGES)) {
    if (
      !page ||
      typeof page.requestedUrl !== "string" ||
      !requested.has(page.requestedUrl) ||
      typeof page.url !== "string" ||
      typeof page.title !== "string" ||
      typeof page.locator !== "string" ||
      typeof page.text !== "string"
    ) {
      continue;
    }
    const finalUrl = approvedUrl(page.url, approvedDomains)
      ?? approvedContainedRedirectUrl(page.url, page.requestedUrl);
    if (!finalUrl || !page.text.trim() || remaining <= 0) continue;
    const text = page.text.slice(0, Math.min(MAX_EXCERPT_CHARACTERS, remaining));
    if (!text.trim()) continue;
    remaining -= text.length;
    result.push({
      id: `public-${result.length + 1}`,
      kind: "employer_public",
      title: page.title.slice(0, 300),
      url: finalUrl,
      locator: page.locator.slice(0, 300),
      text,
      contentHash: await sha256(text),
    });
  }
  return result;
}

async function acceptToolPages(
  pages: readonly ToolPublicPage[],
  characterLimit: number,
  reservedIds: ReadonlySet<string>,
): Promise<SourceExcerpt[]> {
  if (!Array.isArray(pages)) return [];
  const result: SourceExcerpt[] = [];
  const seenIds = new Set(reservedIds);
  let remaining = characterLimit;
  for (const page of pages.slice(0, MAX_PAGES)) {
    if (
      !page ||
      !isNonEmptyString(page.id) ||
      page.id.length > 128 ||
      seenIds.has(page.id) ||
      typeof page.requestedUrl !== "string" ||
      typeof page.url !== "string" ||
      typeof page.title !== "string" ||
      typeof page.locator !== "string" ||
      typeof page.text !== "string"
    ) {
      continue;
    }
    const finalUrl = approvedContainedRedirectUrl(page.url, page.requestedUrl);
    if (!finalUrl || !page.text.trim() || remaining <= 0) continue;
    const text = page.text.slice(0, Math.min(MAX_EXCERPT_CHARACTERS, remaining));
    if (!text.trim()) continue;
    seenIds.add(page.id);
    remaining -= text.length;
    result.push({
      id: page.id,
      kind: "employer_public",
      title: (page.title || new URL(finalUrl).hostname).slice(0, 300),
      url: finalUrl,
      locator: (page.locator || finalUrl).slice(0, 300),
      text,
      contentHash: await sha256(text),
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
  if (
    competencies.some(
      (competency) =>
        competency.claimIds.some((claimId) => !allClaimIds.has(claimId)),
    )
  ) {
    return invalidOutput("A competency cites an unknown claim.");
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
      typeof claim.quote !== "string"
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
      ...(claim as unknown as RoleBrief["employerClaims"][number]),
      quote: canonicalQuote,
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

function validateToolInput(
  bundle: AgentBundle,
  toolId: "public-discovery" | "public-reader",
  input: PublicDiscoveryInput | PublicReadInput,
): string | undefined {
  const declaration = bundle.tools[toolId];
  if (!declaration) return `Host tool '${toolId}' is missing from the bundle`;
  return validateJsonValue(input, declaration.parameters);
}

function normalizeDomain(domain: unknown): string | undefined {
  if (typeof domain !== "string" || domain.length > 253 || !domain.trim()) return undefined;
  const candidate = domain.trim().toLowerCase();
  if (candidate.includes("/") || candidate.includes("@") || candidate.includes(":")) return undefined;
  let host: string;
  try {
    const parsed = new URL(`https://${candidate}`);
    host = parsed.hostname.toLowerCase();
    if (parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.port) return undefined;
  } catch {
    return undefined;
  }
  if (!host || isIP(host) || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return undefined;
  }
  if (
    !host.includes(".") ||
    host.split(".").some(
      (label) =>
        !label ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
    )
  ) {
    return undefined;
  }
  return host;
}

function approvedUrl(value: unknown, domains: readonly string[]): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443") ||
      isIP(host) ||
      !domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
    ) {
      return undefined;
    }
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function publicHttpsUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    const host = normalizeDomain(url.hostname);
    if (
      !host ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443") ||
      isIP(host)
    ) {
      return undefined;
    }
    url.hash = "";
    return url;
  } catch {
    return undefined;
  }
}

function approvedContainedRedirectUrl(finalValue: unknown, requestedValue: unknown): string | undefined {
  const finalUrl = publicHttpsUrl(finalValue);
  const requestedUrl = publicHttpsUrl(requestedValue);
  if (!finalUrl || !requestedUrl) return undefined;
  const finalHost = normalizeDomain(finalUrl.hostname);
  const requestedHost = normalizeDomain(requestedUrl.hostname);
  if (!finalHost || !requestedHost) return undefined;
  if (finalHost === requestedHost) return finalUrl.href;
  const finalDomain = getDomain(finalHost, { allowPrivateDomains: true });
  const requestedDomain = getDomain(requestedHost, { allowPrivateDomains: true });
  if (!finalDomain || !requestedDomain || finalDomain !== requestedDomain) return undefined;
  return finalUrl.href;
}

function addLink(url: string, links: string[], seen: Set<string>): void {
  if (links.length < MAX_LINKS && !seen.has(url)) {
    links.push(url);
    seen.add(url);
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
