import { AGENT_DEFINITION } from "./definition.ts";
import type {
  AgentAdapters,
  AgentErrorCode,
  AgentIssue,
  AgentMetadata,
  AgentOutcome,
  AgentOperation,
  AssessInput,
  Assessment,
  CoachingReview,
  Competency,
  FollowUpPolicy,
  GeneralSuggestion,
  InterviewAgent,
  Observation,
  PracticeQuestion,
  PreparedInterview,
  PrepareInput,
  QuestionPlan,
  ReviewInput,
  ReviewPoint,
  RoleBrief,
  SourceExcerpt,
  SourcedClaim,
} from "./types.ts";

const LIMITS = {
  approvedDomains: 20,
  pages: 6,
  sources: 20,
  evidenceCharacters: 24_000,
  pageCharacters: 6_000,
  answerCharacters: 8_000,
  reviewObservations: 60,
  serializedInputCharacters: 48_000,
  responseCharacters: 48_000,
  baseFollowUps: 1,
  totalFollowUps: 2,
} as const;

const ERROR_MESSAGES: Record<AgentErrorCode, string> = {
  invalid_input: "The request contains invalid input.",
  invalid_output: "The agent returned invalid output.",
  source_unavailable: "One or more public sources are unavailable or rejected.",
  credential_required: "The provider needs credentials.",
  rate_limited: "The provider rate limit was reached.",
  provider_unavailable: "The provider is unavailable.",
  deadline: "The operation timed out.",
};

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

type ModelSuccess<T> = {
  ok: true;
  value: T;
  providerVersion: string;
};

type ModelResult<T> = ModelSuccess<T> | { ok: false; error: AgentIssue };

export class AgentAdapterError extends Error {
  readonly code: AgentErrorCode;
  readonly retryable: boolean;

  constructor(
    code: AgentErrorCode,
    retryable: boolean,
  ) {
    super(ERROR_MESSAGES[code]);
    this.name = "AgentAdapterError";
    this.code = code;
    this.retryable = retryable;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const allowed = new Set([...required, ...optional]);
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => allowed.has(key))
  );
}

function validText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength
  );
}

function validNullableText(
  value: unknown,
  maxLength: number,
): value is string | null {
  return value === null || validText(value, maxLength);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function validReference(value: unknown): value is string {
  return typeof value === "string" && REFERENCE_PATTERN.test(value);
}

function issue(
  code: AgentErrorCode,
  retryable = false,
): AgentIssue {
  return { code, message: ERROR_MESSAGES[code], retryable };
}

function mapAdapterError(
  error: unknown,
  fallback: AgentErrorCode,
): AgentIssue {
  if (error instanceof AgentAdapterError) {
    return issue(error.code, error.retryable);
  }
  return issue(fallback, fallback === "provider_unavailable");
}

function failed<T>(error: AgentIssue): AgentOutcome<T> {
  return { ok: false, error };
}

function metadata(
  evidenceVersion: string,
  providerVersions: readonly string[],
): AgentMetadata {
  return {
    agentId: AGENT_DEFINITION.id,
    agentVersion: AGENT_DEFINITION.version,
    promptVersion: AGENT_DEFINITION.promptVersion,
    schemaVersion: AGENT_DEFINITION.schemaVersion,
    evidenceVersion,
    providerVersions: [...new Set(providerVersions)],
  };
}

function succeeded<T>(
  value: T,
  evidenceVersion: string,
  providerVersions: readonly string[],
  warnings: readonly AgentIssue[] = [],
): AgentOutcome<T> {
  return {
    ok: true,
    value,
    metadata: metadata(evidenceVersion, providerVersions),
    warnings: [...new Map(warnings.map((warning) => [warning.code, warning])).values()],
  };
}

function normalizeDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const domain = value.trim().toLowerCase().replace(/\.$/, "");
  if (
    !DOMAIN_PATTERN.test(domain) ||
    domain === "localhost" ||
    /^\d+(?:\.\d+){3}$/.test(domain)
  ) {
    return null;
  }
  return domain;
}

function isApprovedHost(hostname: string, domains: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function normalizePublicUrl(
  value: unknown,
  domains: readonly string[],
): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port !== "" && url.port !== "443") ||
      !isApprovedHost(url.hostname, domains)
    ) {
      return null;
    }
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function safeCandidateUrls(
  value: unknown,
  domains: readonly string[],
  maxResults: number,
): { urls: string[]; rejected: boolean } {
  if (!Array.isArray(value)) return { urls: [], rejected: true };
  const urls: string[] = [];
  let rejected = value.length > maxResults;
  for (const candidate of value.slice(0, maxResults)) {
    const url = normalizePublicUrl(candidate, domains);
    if (!url) {
      rejected = true;
      continue;
    }
    if (!urls.includes(url)) urls.push(url);
  }
  return { urls, rejected };
}

function validatePrepareInput(value: unknown): PrepareInput | null {
  const keys = [
    "publicContext",
    "approvedDomains",
    "evidenceRevision",
  ] as const;
  const optional = [
    "level",
    "interviewType",
    "questionCount",
    "publicLinks",
    "privateExcerpts",
  ] as const;
  if (!hasExactKeys(value, keys, optional)) return null;
  if (
    !hasExactKeys(value.publicContext, ["company", "role"]) ||
    !validText(value.publicContext.company, 200) ||
    !validText(value.publicContext.role, 200) ||
    !validText(value.evidenceRevision, 160) ||
    !Array.isArray(value.approvedDomains) ||
    value.approvedDomains.length > LIMITS.approvedDomains
  ) {
    return null;
  }

  const domains = value.approvedDomains.map(normalizeDomain);
  if (domains.some((domain) => domain === null)) return null;
  const approvedDomains = [...new Set(domains as string[])];

  if (value.level !== undefined && !validText(value.level, 100)) return null;
  if (
    value.interviewType !== undefined &&
    !validText(value.interviewType, 100)
  ) {
    return null;
  }
  if (
    value.questionCount !== undefined &&
    (!Number.isInteger(value.questionCount) ||
      Number(value.questionCount) < 1 ||
      Number(value.questionCount) > 5)
  ) {
    return null;
  }

  const publicLinks: { url: string }[] = [];
  if (value.publicLinks !== undefined) {
    if (!Array.isArray(value.publicLinks) || value.publicLinks.length > 6) {
      return null;
    }
    for (const link of value.publicLinks) {
      if (!hasExactKeys(link, ["url"])) return null;
      const url = normalizePublicUrl(link.url, approvedDomains);
      if (!url || publicLinks.some((item) => item.url === url)) return null;
      publicLinks.push({ url });
    }
  }

  const privateExcerpts: {
    id: string;
    label: string;
    locator: string;
    text: string;
  }[] = [];
  if (value.privateExcerpts !== undefined) {
    if (
      !Array.isArray(value.privateExcerpts) ||
      value.privateExcerpts.length > LIMITS.sources
    ) {
      return null;
    }
    const ids = new Set<string>();
    let totalCharacters = 0;
    for (const excerpt of value.privateExcerpts) {
      if (
        !hasExactKeys(excerpt, ["id", "label", "locator", "text"]) ||
        !validId(excerpt.id) ||
        !validText(excerpt.label, 120) ||
        !validText(excerpt.locator, 240) ||
        !validText(excerpt.text, LIMITS.evidenceCharacters) ||
        ids.has(excerpt.id)
      ) {
        return null;
      }
      totalCharacters += excerpt.text.length;
      if (totalCharacters > LIMITS.evidenceCharacters) return null;
      ids.add(excerpt.id);
      privateExcerpts.push({
        id: excerpt.id,
        label: excerpt.label,
        locator: excerpt.locator,
        text: excerpt.text,
      });
    }
  }

  return {
    publicContext: {
      company: value.publicContext.company,
      role: value.publicContext.role,
    },
    approvedDomains,
    evidenceRevision: value.evidenceRevision,
    ...(value.level === undefined ? {} : { level: value.level }),
    ...(value.interviewType === undefined
      ? {}
      : { interviewType: value.interviewType }),
    questionCount:
      value.questionCount === undefined ? 5 : Number(value.questionCount),
    publicLinks,
    privateExcerpts,
  };
}

function publicPageValues(
  value: unknown,
  requestedUrls: readonly string[],
  domains: readonly string[],
  maxCharacters: number,
): { pages: Omit<SourceExcerpt, "id">[]; rejected: boolean } {
  if (!Array.isArray(value)) return { pages: [], rejected: true };
  let rejected = value.length > LIMITS.pages;
  let remaining = maxCharacters;
  const seen = new Set<string>();
  const pages: Omit<SourceExcerpt, "id">[] = [];

  for (const page of value.slice(0, LIMITS.pages)) {
    if (
      !hasExactKeys(page, [
        "requestedUrl",
        "url",
        "title",
        "locator",
        "text",
      ]) ||
      !validText(page.requestedUrl, 2048) ||
      !validText(page.url, 2048) ||
      !validText(page.title, 500) ||
      !validText(page.locator, 500) ||
      !validText(page.text, 1_000_000)
    ) {
      rejected = true;
      continue;
    }

    const requestedUrl = normalizePublicUrl(page.requestedUrl, domains);
    const url = normalizePublicUrl(page.url, domains);
    if (
      !requestedUrl ||
      !url ||
      !requestedUrls.includes(requestedUrl) ||
      seen.has(url) ||
      remaining <= 0
    ) {
      rejected = true;
      continue;
    }

    const length = Math.min(
      page.text.length,
      LIMITS.pageCharacters,
      remaining,
    );
    if (length < page.text.length) rejected = true;
    const excerpt = page.text.slice(0, length);
    if (!excerpt.trim()) {
      rejected = true;
      continue;
    }

    pages.push({
      kind: "employer_public",
      title: page.title.slice(0, 200),
      url,
      locator: page.locator.slice(0, 300),
      text: excerpt,
      contentHash: "",
    });
    seen.add(url);
    remaining -= excerpt.length;
  }

  return { pages, rejected };
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function makeEvidence(
  input: PrepareInput,
  publicPages: readonly Omit<SourceExcerpt, "id">[],
): Promise<{ revision: string; sources: readonly SourceExcerpt[] }> {
  const usedIds = new Set(input.privateExcerpts?.map((source) => source.id) ?? []);
  let publicIndex = 1;
  const sources: SourceExcerpt[] = [];

  for (const page of publicPages) {
    let id = `public-${publicIndex++}`;
    while (usedIds.has(id)) id = `public-${publicIndex++}`;
    usedIds.add(id);
    sources.push({
      ...page,
      id,
      contentHash: await sha256(page.text),
    });
  }

  for (const excerpt of input.privateExcerpts ?? []) {
    sources.push({
      id: excerpt.id,
      kind: "candidate_material",
      title: excerpt.label,
      locator: excerpt.locator,
      text: excerpt.text,
      contentHash: await sha256(excerpt.text),
    });
  }

  const revision = await sha256(
    JSON.stringify({
      version: AGENT_DEFINITION.evidenceVersion,
      baseRevision: input.evidenceRevision,
      sources: sources.map(
        ({ id, kind, title, url, locator, text, contentHash }) => ({
          id,
          kind,
          title,
          url: url ?? null,
          locator,
          text,
          contentHash,
        }),
      ),
    }),
  );

  return {
    revision: `sha256:${revision}`,
    sources: sources.map((source) => Object.freeze(source)),
  };
}

function validClaim(
  value: unknown,
  sources: ReadonlyMap<string, SourceExcerpt>,
  expectedKind: SourceExcerpt["kind"],
): value is SourcedClaim {
  if (
    !hasExactKeys(value, ["id", "text", "sourceId", "quote"]) ||
    !validId(value.id) ||
    !validText(value.text, 500) ||
    !validId(value.sourceId) ||
    !validText(value.quote, 600)
  ) {
    return false;
  }
  const source = sources.get(value.sourceId);
  return (
    source !== undefined &&
    source.kind === expectedKind &&
    source.text.includes(value.quote)
  );
}

function uniqueIds<T extends { id: string }>(items: readonly T[]): boolean {
  return new Set(items.map((item) => item.id)).size === items.length;
}

function validateResearch(
  value: unknown,
  sources: readonly SourceExcerpt[],
  role: string,
  level: string,
): RoleBrief | null {
  if (
    !hasExactKeys(value, [
      "competencies",
      "employerClaims",
      "suppliedClaims",
      "generalSuggestions",
      "gaps",
    ]) ||
    !Array.isArray(value.competencies) ||
    value.competencies.length > 12 ||
    !Array.isArray(value.employerClaims) ||
    value.employerClaims.length > 20 ||
    !Array.isArray(value.suppliedClaims) ||
    value.suppliedClaims.length > 20 ||
    !Array.isArray(value.generalSuggestions) ||
    value.generalSuggestions.length > 12 ||
    !Array.isArray(value.gaps) ||
    value.gaps.length > 12
  ) {
    return null;
  }

  const sourceMap = new Map(sources.map((source) => [source.id, source]));
  const employerClaims: SourcedClaim[] = [];
  const suppliedClaims: SourcedClaim[] = [];
  for (const claim of value.employerClaims) {
    if (!validClaim(claim, sourceMap, "employer_public")) return null;
    employerClaims.push(claim);
  }
  for (const claim of value.suppliedClaims) {
    if (!validClaim(claim, sourceMap, "candidate_material")) return null;
    suppliedClaims.push(claim);
  }

  const claimIds = new Set([
    ...employerClaims.map((claim) => claim.id),
    ...suppliedClaims.map((claim) => claim.id),
  ]);
  if (claimIds.size !== employerClaims.length + suppliedClaims.length) {
    return null;
  }

  const competencies: Competency[] = [];
  for (const item of value.competencies) {
    if (
      !hasExactKeys(item, ["id", "name", "claimIds"]) ||
      !validId(item.id) ||
      !validText(item.name, 120) ||
      !Array.isArray(item.claimIds) ||
      item.claimIds.length < 1 ||
      item.claimIds.length > 20 ||
      item.claimIds.some((id) => !validId(id) || !claimIds.has(id)) ||
      new Set(item.claimIds).size !== item.claimIds.length
    ) {
      return null;
    }
    competencies.push({
      id: item.id,
      name: item.name,
      claimIds: item.claimIds,
    });
  }

  const generalSuggestions: GeneralSuggestion[] = [];
  for (const item of value.generalSuggestions) {
    if (
      !hasExactKeys(item, ["id", "text", "label"]) ||
      !validId(item.id) ||
      !validText(item.text, 300) ||
      item.label !== "general"
    ) {
      return null;
    }
    generalSuggestions.push(item as GeneralSuggestion);
  }

  const allIds = [
    ...employerClaims,
    ...suppliedClaims,
    ...generalSuggestions,
  ];
  if (
    !uniqueIds(allIds) ||
    new Set(competencies.map((item) => item.id)).size !== competencies.length ||
    value.gaps.some((gap) => !validText(gap, 240))
  ) {
    return null;
  }

  const sourceStatus: RoleBrief["sourceStatus"] =
    sources.length === 0
      ? "missing_sources"
      : claimIds.size === 0
        ? "general_only"
        : "grounded";

  return {
    roleScope: role,
    seniority: level || "unspecified",
    competencies,
    employerClaims,
    suppliedClaims,
    generalSuggestions,
    gaps: value.gaps,
    sourceStatus,
  };
}

function fallbackBrief(role: string, level: string | undefined): RoleBrief {
  return {
    roleScope: role,
    seniority: level || "unspecified",
    competencies: [],
    employerClaims: [],
    suppliedClaims: [],
    generalSuggestions: [],
    gaps: ["No source evidence is available."],
    sourceStatus: "missing_sources",
  };
}

function validateQuestion(
  value: unknown,
  claimIds: ReadonlySet<string>,
): PracticeQuestion | null {
  if (
    !hasExactKeys(value, [
      "id",
      "text",
      "competency",
      "difficulty",
      "claimIds",
      "generic",
      "followUpIntent",
      "anchors",
    ]) ||
    !validId(value.id) ||
    !validText(value.text, 500) ||
    !validText(value.competency, 120) ||
    !["introductory", "intermediate", "advanced"].includes(
      String(value.difficulty),
    ) ||
    !Array.isArray(value.claimIds) ||
    value.claimIds.length > 20 ||
    value.claimIds.some((id) => !validId(id) || !claimIds.has(id)) ||
    new Set(value.claimIds).size !== value.claimIds.length ||
    typeof value.generic !== "boolean" ||
    value.generic !== (value.claimIds.length === 0) ||
    !validNullableText(value.followUpIntent, 240) ||
    !Array.isArray(value.anchors) ||
    value.anchors.length < 1 ||
    value.anchors.length > 3
  ) {
    return null;
  }

  const anchors: PracticeQuestion["anchors"][number][] = [];
  for (const anchor of value.anchors) {
    if (
      !hasExactKeys(anchor, [
        "id",
        "label",
        "coveredWhen",
        "partialWhen",
      ]) ||
      !validId(anchor.id) ||
      !validText(anchor.label, 120) ||
      !validText(anchor.coveredWhen, 240) ||
      !validText(anchor.partialWhen, 240)
    ) {
      return null;
    }
    anchors.push({
      id: anchor.id,
      label: anchor.label,
      coveredWhen: anchor.coveredWhen,
      partialWhen: anchor.partialWhen,
    });
  }
  if (new Set(anchors.map((anchor) => anchor.id)).size !== anchors.length) {
    return null;
  }

  return {
    id: value.id,
    text: value.text,
    competency: value.competency,
    difficulty: value.difficulty as PracticeQuestion["difficulty"],
    claimIds: value.claimIds,
    generic: value.generic,
    followUpIntent: value.followUpIntent,
    anchors,
  };
}

function validatePlan(
  value: unknown,
  brief: RoleBrief,
  questionCount: number,
): readonly PracticeQuestion[] | null {
  if (
    !hasExactKeys(value, ["questions"]) ||
    !Array.isArray(value.questions) ||
    value.questions.length !== questionCount
  ) {
    return null;
  }

  const allowedClaims = new Set([
    ...brief.employerClaims.map((claim) => claim.id),
    ...brief.suppliedClaims.map((claim) => claim.id),
  ]);
  const questions: PracticeQuestion[] = [];
  for (const item of value.questions) {
    const question = validateQuestion(item, allowedClaims);
    if (!question) return null;
    questions.push(question);
  }
  if (new Set(questions.map((question) => question.id)).size !== questions.length) {
    return null;
  }

  const normalizedTexts = questions.map((question) =>
    question.text.toLowerCase().replace(/[\W_]+/g, " ").trim(),
  );
  if (new Set(normalizedTexts).size !== normalizedTexts.length) return null;

  const anchorIds = questions.flatMap((question) =>
    question.anchors.map((anchor) => anchor.id),
  );
  if (new Set(anchorIds).size !== anchorIds.length) return null;

  return Object.freeze(
    questions.map((question) =>
      Object.freeze({
        ...question,
        claimIds: Object.freeze([...question.claimIds]),
        anchors: Object.freeze(
          question.anchors.map((anchor) => Object.freeze({ ...anchor })),
        ),
      }),
    ),
  );
}

async function callModel<T>(
  adapters: AgentAdapters,
  operation: AgentOperation,
  input: unknown,
  validate: (value: unknown) => T | null,
): Promise<ModelResult<T>> {
  const definition = AGENT_DEFINITION.operations[operation];
  const serializedInput = JSON.stringify(input);
  if (serializedInput.length > LIMITS.serializedInputCharacters) {
    return { ok: false, error: issue("invalid_input") };
  }

  const attempts = 2;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const reply: unknown = await adapters.responses.create({
        operation,
        instructions: definition.prompt,
        input: serializedInput,
        text: {
          format: {
            type: "json_schema",
            name: definition.schemaName,
            strict: true,
            schema: definition.schema,
          },
        },
        maxOutputTokens: definition.maxOutputTokens,
        store: false,
      });
      if (
        !hasExactKeys(reply, ["outputText", "providerVersion"]) ||
        !validText(reply.outputText, LIMITS.responseCharacters) ||
        !validText(reply.providerVersion, 120)
      ) {
        if (attempt === 0 && definition.retryInvalidOutput) continue;
        return { ok: false, error: issue("invalid_output") };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(reply.outputText);
      } catch {
        if (attempt === 0 && definition.retryInvalidOutput) continue;
        return { ok: false, error: issue("invalid_output") };
      }
      const value = validate(parsed);
      if (value === null) {
        if (attempt === 0 && definition.retryInvalidOutput) continue;
        return { ok: false, error: issue("invalid_output") };
      }
      return {
        ok: true,
        value,
        providerVersion: reply.providerVersion,
      };
    } catch (error) {
      const mapped = mapAdapterError(error, "provider_unavailable");
      if (attempt === 0 && mapped.retryable) continue;
      return { ok: false, error: mapped };
    }
  }
  return { ok: false, error: issue("provider_unavailable", true) };
}

function freezeBrief(brief: RoleBrief): RoleBrief {
  return Object.freeze({
    ...brief,
    competencies: Object.freeze(
      brief.competencies.map((item) =>
        Object.freeze({ ...item, claimIds: Object.freeze([...item.claimIds]) }),
      ),
    ),
    employerClaims: Object.freeze([...brief.employerClaims]),
    suppliedClaims: Object.freeze([...brief.suppliedClaims]),
    generalSuggestions: Object.freeze([...brief.generalSuggestions]),
    gaps: Object.freeze([...brief.gaps]),
  });
}

function evidenceInput(sources: readonly SourceExcerpt[]) {
  return sources.map(({ id, kind, title, url, locator, text }) => ({
    id,
    kind,
    title,
    ...(url ? { url } : {}),
    locator,
    text,
  }));
}

async function prepare(
  adapters: AgentAdapters,
  value: PrepareInput,
): Promise<AgentOutcome<PreparedInterview>> {
  const input = validatePrepareInput(value);
  if (!input) return failed(issue("invalid_input"));

  const warnings: AgentIssue[] = [];
  const links = input.publicLinks?.map((link) => link.url) ?? [];
  if (
    adapters.discovery &&
    links.length < LIMITS.pages &&
    input.approvedDomains.length > 0
  ) {
    const maxResults = LIMITS.pages - links.length;
    try {
      const candidates = await adapters.discovery.discover({
        publicContext: Object.freeze({ ...input.publicContext }),
        approvedDomains: Object.freeze([...input.approvedDomains]),
        maxResults,
      });
      const safe = safeCandidateUrls(
        candidates,
        input.approvedDomains,
        maxResults,
      );
      links.push(...safe.urls.filter((url) => !links.includes(url)));
      if (safe.rejected) warnings.push(issue("source_unavailable"));
    } catch (error) {
      warnings.push(mapAdapterError(error, "source_unavailable"));
    }
  }

  const privateCharacters = (input.privateExcerpts ?? []).reduce(
    (total, excerpt) => total + excerpt.text.length,
    0,
  );
  const publicBudget = LIMITS.evidenceCharacters - privateCharacters;
  let publicPages: Omit<SourceExcerpt, "id">[] = [];
  if (links.length > 0 && publicBudget > 0) {
    try {
      const pages: unknown = await adapters.reader.read({
        links: links.slice(0, LIMITS.pages).map((url) => ({ url })),
        maxPages: LIMITS.pages,
        maxTotalCharacters: publicBudget,
      });
      const safe = publicPageValues(
        pages,
        links,
        input.approvedDomains,
        publicBudget,
      );
      publicPages = safe.pages;
      if (safe.rejected) warnings.push(issue("source_unavailable"));
    } catch (error) {
      warnings.push(mapAdapterError(error, "source_unavailable"));
    }
  }

  const evidence = await makeEvidence(input, publicPages);
  const sources = evidence.sources;
  let brief: RoleBrief;
  const providerVersions: string[] = [];

  if (sources.length === 0) {
    brief = fallbackBrief(input.publicContext.role, input.level);
  } else {
    const research = await callModel(
      adapters,
      "research",
      {
        company: input.publicContext.company,
        role: input.publicContext.role,
        level: input.level ?? null,
        evidenceRevision: evidence.revision,
        sources: evidenceInput(sources),
      },
      (result) =>
        validateResearch(
          result,
          sources,
          input.publicContext.role,
          input.level ?? "",
        ),
    );
    if (!research.ok) return failed(research.error);
    brief = research.value;
    providerVersions.push(research.providerVersion);
  }
  brief = freezeBrief(brief);

  if (links.length > 0 && publicPages.length === 0) {
    warnings.push(issue("source_unavailable"));
  }

  const prepared = await callModel(
    adapters,
    "prepare",
    {
      role: input.publicContext.role,
      interviewType: input.interviewType ?? null,
      level: input.level ?? null,
      questionCount: input.questionCount,
      evidenceRevision: evidence.revision,
      brief,
    },
    (result) =>
      validatePlan(
        result,
        brief,
        input.questionCount ?? 5,
      ),
  );
  if (!prepared.ok) return failed(prepared.error);
  providerVersions.push(prepared.providerVersion);

  const plan: QuestionPlan = Object.freeze({
    rubricVersion: AGENT_DEFINITION.rubricVersion,
    evidenceRevision: evidence.revision,
    questions: prepared.value,
  });
  return succeeded(
    {
      brief,
      plan,
      evidence,
      sourceStatus: brief.sourceStatus,
    },
    evidence.revision,
    providerVersions,
    warnings,
  );
}

function validateFollowUpPolicy(
  value: unknown,
  question: PracticeQuestion,
): FollowUpPolicy | null {
  if (
    !hasExactKeys(value, [
      "allowed",
      "baseFollowUps",
      "totalFollowUps",
      "allowedAnchorIds",
    ]) ||
    typeof value.allowed !== "boolean" ||
    !Number.isInteger(value.baseFollowUps) ||
    Number(value.baseFollowUps) < 0 ||
    Number(value.baseFollowUps) > LIMITS.baseFollowUps ||
    !Number.isInteger(value.totalFollowUps) ||
    Number(value.totalFollowUps) < 0 ||
    Number(value.totalFollowUps) > LIMITS.totalFollowUps ||
    !Array.isArray(value.allowedAnchorIds) ||
    value.allowedAnchorIds.length > question.anchors.length
  ) {
    return null;
  }
  const anchorIds = new Set(question.anchors.map((anchor) => anchor.id));
  if (
    value.allowedAnchorIds.some(
      (id) => !validId(id) || !anchorIds.has(id),
    ) ||
    new Set(value.allowedAnchorIds).size !== value.allowedAnchorIds.length
  ) {
    return null;
  }
  return {
    allowed: value.allowed,
    baseFollowUps: Number(value.baseFollowUps),
    totalFollowUps: Number(value.totalFollowUps),
    allowedAnchorIds: value.allowedAnchorIds,
  };
}

function validateAssessmentInput(value: unknown): AssessInput | null {
  if (
    !hasExactKeys(value, [
      "evidenceRevision",
      "question",
      "answer",
      "followUp",
    ]) ||
    !validText(value.evidenceRevision, 200) ||
    !hasExactKeys(value.answer, ["id", "questionId", "version", "text"]) ||
    !validId(value.answer.id) ||
    !validId(value.answer.questionId) ||
    !validText(value.answer.version, 120) ||
    !validText(value.answer.text, LIMITS.answerCharacters)
  ) {
    return null;
  }
  const claimedIds =
    isRecord(value.question) && Array.isArray(value.question.claimIds)
      ? new Set(value.question.claimIds.filter(validId))
      : new Set<string>();
  const question = validateQuestion(value.question, claimedIds);
  if (
    !question ||
    value.answer.questionId !== question.id
  ) {
    return null;
  }
  const followUp = validateFollowUpPolicy(value.followUp, question);
  if (!followUp) return null;
  return {
    evidenceRevision: value.evidenceRevision,
    question,
    answer: {
      id: value.answer.id,
      questionId: value.answer.questionId,
      version: value.answer.version,
      text: value.answer.text,
    },
    followUp,
  };
}

function validateAssessment(
  value: unknown,
  input: AssessInput,
): Assessment | null {
  if (
    !hasExactKeys(value, ["observations", "feedback", "followUp"]) ||
    !Array.isArray(value.observations) ||
    value.observations.length !== input.question.anchors.length ||
    !hasExactKeys(value.feedback, ["strength", "improvement"]) ||
    !validNullableText(value.feedback.strength, 240) ||
    !validNullableText(value.feedback.improvement, 240)
  ) {
    return null;
  }

  const anchors = new Map(
    input.question.anchors.map((anchor) => [anchor.id, anchor]),
  );
  const seen = new Set<string>();
  const ratings = new Map<string, Observation["rating"]>();
  const observations: Observation[] = [];
  for (const item of value.observations) {
    if (
      !hasExactKeys(item, ["anchorId", "rating", "quote", "reason"]) ||
      !validId(item.anchorId) ||
      !anchors.has(item.anchorId) ||
      seen.has(item.anchorId) ||
      !["covered", "partial", "missing", "not_assessed"].includes(
        String(item.rating),
      ) ||
      !validNullableText(item.quote, 1000) ||
      !validText(item.reason, 300)
    ) {
      return null;
    }

    let quoteRange: Observation["quoteRange"] = null;
    if (item.rating === "covered" || item.rating === "partial") {
      if (!validText(item.quote, 1000)) return null;
      const start = input.answer.text.indexOf(item.quote);
      if (start < 0) return null;
      quoteRange = { start, end: start + item.quote.length };
    } else if (item.quote !== null) {
      return null;
    }

    seen.add(item.anchorId);
    ratings.set(item.anchorId, item.rating as Observation["rating"]);
    observations.push({
      id: `${input.answer.id}:${item.anchorId}`,
      answerId: input.answer.id,
      questionId: input.question.id,
      anchorId: item.anchorId,
      rating: item.rating as Observation["rating"],
      quote: item.quote,
      quoteRange,
      reason: item.reason,
    });
  }
  if (seen.size !== anchors.size) return null;

  let followUp: Assessment["followUp"] = null;
  if (value.followUp !== null) {
    if (
      !hasExactKeys(value.followUp, ["anchorId", "text"]) ||
      !validId(value.followUp.anchorId) ||
      !validText(value.followUp.text, 280) ||
      !input.followUp.allowed ||
      input.followUp.baseFollowUps >= LIMITS.baseFollowUps ||
      input.followUp.totalFollowUps >= LIMITS.totalFollowUps ||
      !input.followUp.allowedAnchorIds.includes(value.followUp.anchorId) ||
      !["partial", "missing"].includes(
        String(ratings.get(value.followUp.anchorId)),
      )
    ) {
      return null;
    }
    followUp = {
      anchorId: value.followUp.anchorId,
      text: value.followUp.text,
    };
  }

  return {
    observations,
    feedback: {
      strength: value.feedback.strength,
      improvement: value.feedback.improvement,
    },
    followUp,
  };
}

async function assess(
  adapters: AgentAdapters,
  value: AssessInput,
): Promise<AgentOutcome<Assessment>> {
  const input = validateAssessmentInput(value);
  if (!input) return failed(issue("invalid_input"));
  const result = await callModel(
    adapters,
    "assess",
    {
      question: input.question,
      committedAnswer: input.answer,
      allowedRatings: ["covered", "partial", "missing", "not_assessed"],
      followUpPolicy: input.followUp,
    },
    (output) => validateAssessment(output, input),
  );
  if (!result.ok) return failed(result.error);
  return succeeded(
    result.value,
    input.evidenceRevision,
    [result.providerVersion],
  );
}

function validObservation(value: unknown): value is Observation {
  if (
    !hasExactKeys(value, [
      "id",
      "answerId",
      "questionId",
      "anchorId",
      "rating",
      "quote",
      "quoteRange",
      "reason",
    ]) ||
    !validReference(value.id) ||
    !validId(value.answerId) ||
    !validId(value.questionId) ||
    !validId(value.anchorId) ||
    !["covered", "partial", "missing", "not_assessed"].includes(
      String(value.rating),
    ) ||
    !validNullableText(value.quote, 1000) ||
    !validText(value.reason, 300)
  ) {
    return false;
  }

  if (value.rating === "covered" || value.rating === "partial") {
    return (
      typeof value.quote === "string" &&
      hasExactKeys(value.quoteRange, ["start", "end"]) &&
      Number.isInteger(value.quoteRange.start) &&
      Number.isInteger(value.quoteRange.end) &&
      value.quoteRange.start >= 0 &&
      value.quoteRange.end - value.quoteRange.start === value.quote.length
    );
  }
  return value.quote === null && value.quoteRange === null;
}

function validateReviewInput(value: unknown): ReviewInput | null {
  if (
    !hasExactKeys(value, ["evidenceRevision", "observations"]) ||
    !validText(value.evidenceRevision, 200) ||
    !Array.isArray(value.observations) ||
    value.observations.length === 0 ||
    value.observations.length > LIMITS.reviewObservations ||
    value.observations.some((item) => !validObservation(item)) ||
    new Set(value.observations.map((item) => item.id)).size !==
      value.observations.length
  ) {
    return null;
  }
  return {
    evidenceRevision: value.evidenceRevision,
    observations: value.observations,
  };
}

const FORBIDDEN_REVIEW_TEXT =
  /\b(?:i|we|my|our|hire|hiring|employability|fit)\b|\bsuitable candidate\b|\b(?:sample answer|example answer|you can say|say this)\b/i;

function validateReviewPoint(
  value: unknown,
  observations: ReadonlyMap<string, Observation>,
  group: "keep" | "change" | "exercise",
): ReviewPoint | null {
  if (
    !hasExactKeys(value, ["observationIds", "text"]) ||
    !Array.isArray(value.observationIds) ||
    value.observationIds.length < 1 ||
    value.observationIds.length > 5 ||
    value.observationIds.some(
      (id) => !validReference(id) || !observations.has(id),
    ) ||
    new Set(value.observationIds).size !== value.observationIds.length ||
    !validText(value.text, 280) ||
    FORBIDDEN_REVIEW_TEXT.test(value.text)
  ) {
    return null;
  }

  const linked = value.observationIds.map((id) => observations.get(id)!);
  if (
    group === "keep" &&
    linked.every((item) => item.rating === "missing" || item.rating === "not_assessed")
  ) {
    return null;
  }
  if (
    group === "change" &&
    linked.every((item) => item.rating === "covered" || item.rating === "not_assessed")
  ) {
    return null;
  }
  return {
    observationIds: value.observationIds,
    text: value.text,
  };
}

function validateReview(
  value: unknown,
  input: ReviewInput,
): CoachingReview | null {
  if (
    !hasExactKeys(value, ["keep", "change", "exercise"]) ||
    !Array.isArray(value.keep) ||
    value.keep.length > 3 ||
    !Array.isArray(value.change) ||
    value.change.length > 3 ||
    !Array.isArray(value.exercise) ||
    value.exercise.length > 3
  ) {
    return null;
  }

  const observations = new Map(
    input.observations.map((item) => [item.id, item]),
  );
  const groups = {} as Record<
    "keep" | "change" | "exercise",
    ReviewPoint[]
  >;
  for (const group of ["keep", "change", "exercise"] as const) {
    groups[group] = [];
    const items = value[group];
    if (!Array.isArray(items)) return null;
    for (const item of items) {
      const point = validateReviewPoint(item, observations, group);
      if (!point) return null;
      groups[group].push(point);
    }
  }
  return groups;
}

async function review(
  adapters: AgentAdapters,
  value: ReviewInput,
): Promise<AgentOutcome<CoachingReview>> {
  const input = validateReviewInput(value);
  if (!input) return failed(issue("invalid_input"));
  const result = await callModel(
    adapters,
    "review",
    {
      observations: input.observations.map(
        ({ id, questionId, anchorId, rating, quote, reason }) => ({
          id,
          questionId,
          anchorId,
          rating,
          quote,
          reason,
        }),
      ),
    },
    (output) => validateReview(output, input),
  );
  if (!result.ok) return failed(result.error);
  return succeeded(
    result.value,
    input.evidenceRevision,
    [result.providerVersion],
  );
}

export function createAgent(adapters: AgentAdapters): InterviewAgent {
  return {
    prepare: (input: PrepareInput) => prepare(adapters, input),
    assess: (input: AssessInput) => assess(adapters, input),
    review: (input: ReviewInput) => review(adapters, input),
  };
}
