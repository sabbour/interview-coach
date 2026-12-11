import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { searchFoundryPublicWeb } from '../copilot-sdk';
import { fetchPublicWebPage, publicWebUrlKey, PublicFetchError, SEARCH_BLOCKED_HOSTS, type BrowserPageReader } from '../web-fetch';
import {
  adapterError,
  completedOutputText,
  FoundryResponseError,
  normalizeFoundryEndpoint,
  unwrapJsonCodeFence,
} from '../foundry';

type JsonRecord = Record<string, unknown>;
const RESPONSE_TIMEOUT_MS = 90_000;
const SAFE_PROTOCOL_PROVIDER_CODES = new Set([
  'access_denied', 'content_filter', 'deployment_not_found', 'invalid_api_key',
  'invalid_deployment', 'invalid_model', 'invalid_request_error', 'model_not_found',
  'not_found', 'rate_limit_exceeded', 'unauthorized', 'unsupported_parameter',
  'unsupported_tool',
]);

type EvaluationPhase =
  | 'candidate'
  | 'question_judge'
  | 'coach_guidance'
  | 'coach_feedback'
  | 'final_judge';

type ResearchSource = {
  sourceId: string;
  title: string;
  url: string;
  text: string;
  query: string;
};

type ResearchAttempt = {
  query: string;
  status: 'completed' | 'empty' | 'failed';
  sourceCount: number;
  errorCode: string | null;
};

type QuestionResearch = {
  sources: ResearchSource[];
  attempts: ResearchAttempt[];
};

export type AutomaticProtocolOptions = {
  endpoint: string;
  deployment: string;
  apiKey: string;
  schemaDirectory: string;
  maxPasses: number;
  fetch?: typeof globalThis.fetch;
  readBrowserPage?: BrowserPageReader;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function phaseForRequest(request: unknown): EvaluationPhase {
  if (!isRecord(request)) throw new TypeError('Automatic protocol request is invalid.');
  if (request.schemaVersion === 'interview-coach-candidate-request/v2') return 'candidate';
  if (['interview-coach-judge-request/v1', 'interview-coach-judge-request/v2']
    .includes(String(request.schemaVersion))
    && request.phase === 'question') return 'question_judge';
  if (request.schemaVersion === 'interview-coach-coach-guidance-judge-request/v1') {
    return 'coach_guidance';
  }
  if (request.schemaVersion === 'interview-coach-coach-feedback-judge-request/v1') {
    return 'coach_feedback';
  }
  if (request.schemaVersion === 'interview-coach-judge-request/v1'
    && request.phase === 'transcript') return 'final_judge';
  throw new TypeError('Automatic protocol request phase is unsupported.');
}

function responseSchemaFile(phase: EvaluationPhase, request: unknown) {
  switch (phase) {
    case 'candidate': return 'candidate-response-v1.schema.json';
    case 'question_judge':
      return isRecord(request)
        && request.schemaVersion === 'interview-coach-judge-request/v1'
        ? 'judge-response-v1.schema.json'
        : 'judge-response-v2.schema.json';
    case 'coach_guidance': return 'coach-guidance-judge-response-v1.schema.json';
    case 'coach_feedback': return 'coach-feedback-judge-response-v1.schema.json';
    case 'final_judge': return 'judge-response-v1.schema.json';
  }
}

function responseFormatName(phase: EvaluationPhase) {
  return `interview_coach_${phase}_response`;
}

function promptInstructions(phase: EvaluationPhase, repairError: string | null) {
  const task = phase === 'candidate'
    ? 'Produce one synthetic candidate answer using only the supplied candidate request v2.'
    : phase === 'question_judge'
      ? 'Judge only this answer-blind request. Use only its supplied independent public research for company evidence; if that evidence is empty or insufficient, mark company evidence unavailable. Do not use prior calls, candidate persona, response path, or generation instructions.'
      : 'Judge only the supplied request for this phase. Do not use prior calls, candidate persona, response path, or generation instructions.';
  return [
    task,
    repairError
      ? `The previous output failed contract validation: ${repairError} Recompute the response from the unchanged allowed request and return exactly one valid JSON object. Include every required field, no extra fields, and use the exact request IDs.`
      : 'Return only a JSON object. Do not use Markdown or code fences.',
  ].join(' ');
}

function companyResearchContext(request: JsonRecord) {
  const context = isRecord(request.context) ? request.context : {};
  const company = typeof context.company === 'string' ? context.company.trim() : '';
  if (!company) return null;
  const role = typeof context.role === 'string' ? context.role.trim() : '';
  const stage = typeof context.stage === 'string' ? context.stage.trim() : '';
  return { company, role, stage };
}

function fallbackResearchQueries(context: { company: string; role: string; stage: string }) {
  return [
    `${context.company} careers interview process ${context.role}`,
    `${context.company} interview preparation ${context.role} ${context.stage}`,
    `${context.company} ${context.role} interview candidate guidance`,
  ]
    .map((query) => query.trim().slice(0, 200))
    .filter((query, index, values) => values.indexOf(query) === index);
}

function questionResearchKey(request: JsonRecord) {
  const context = companyResearchContext(request);
  return context
    ? JSON.stringify([context.company.toLowerCase(), context.role.toLowerCase(), context.stage.toLowerCase()])
    : null;
}

async function fetchResearchPage(
  url: string,
  options: AutomaticProtocolOptions,
) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await fetchPublicWebPage(url, {
        maxLength: 12_000,
        blockedRedirectHosts: SEARCH_BLOCKED_HOSTS,
      }, { readBrowserPage: options.readBrowserPage });
    } catch (error) {
      const code = error instanceof PublicFetchError
        ? error.code
        : error instanceof DOMException && error.name === 'TimeoutError'
          ? 'timeout'
          : 'fetch_failed';
      if (attempt === 0 && ['http_429', 'timeout', 'fetch_failed'].includes(code)) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
  throw new TypeError('Public page fetch exhausted its retry budget.');
}

async function planQuestionJudgeResearch(
  context: { company: string; role: string; stage: string },
  priorAttempts: readonly ResearchAttempt[],
  options: AutomaticProtocolOptions,
) {
  const response = await (options.fetch ?? globalThis.fetch)(
    normalizeFoundryEndpoint(options.endpoint),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'api-key': options.apiKey,
        authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model: options.deployment,
        store: false,
        instructions: [
          'You are planning independent public research for an interview question judge.',
          'Develop up to three distinct web-search queries for the supplied company, role, and stage.',
          priorAttempts.length
            ? 'Earlier queries returned empty or failed. Broaden the role family, remove nonstandard seniority terms, and avoid repeated narrow filters.'
            : 'Start broad enough to find official role-family interview guidance, then narrow by stage or seniority.',
          'Prefer official careers or candidate-preparation pages, then named professional guidance, then clearly attributable community reports.',
          'Do not select Glassdoor search terms or results. The site denies this app fetcher; use accessible sources instead.',
          'Do not use site filters, provide facts, choose an interview topic, repeat prior queries, or invent URLs.',
          'Return only JSON: {"queries":["query one","query two"]}.',
        ].join(' '),
        input: JSON.stringify({ ...context, priorAttempts }),
        max_output_tokens: 1_024,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
    },
  );
  if (!response.ok) throw new Error(`http_${response.status}`);
  const payload = JSON.parse(await response.text()) as unknown;
  const outputText = completedOutputText(payload);
  const planned = outputText ? JSON.parse(unwrapJsonCodeFence(outputText)) as unknown : null;
  const queries = isRecord(planned) && Array.isArray(planned.queries)
    ? planned.queries
      .filter((query): query is string => typeof query === 'string' && !!query.trim())
      .map((query) => query.trim().slice(0, 200))
      .filter((query) => !priorAttempts.some((attempt) => attempt.query === query))
      .slice(0, 3)
    : [];
  if (!queries.length) throw new Error('query_plan_empty');
  return queries;
}

async function findQuestionJudgeResearch(
  request: JsonRecord,
  options: AutomaticProtocolOptions,
): Promise<{ sources: ResearchSource[]; attempts: ResearchAttempt[] }> {
  const context = companyResearchContext(request);
  if (!context) return { sources: [], attempts: [] };
  const attempts: ResearchAttempt[] = [];
  const sources: ResearchSource[] = [];
  const seenUrls = new Set<string>();
  try {
    for (let round = 0; round < 2 && sources.length < 6 && attempts.length < 6; round += 1) {
      let queries: string[];
      try {
        queries = await planQuestionJudgeResearch(context, attempts, options);
      } catch (error) {
        attempts.push({
          query: 'independent research plan',
          status: 'failed',
          sourceCount: 0,
          errorCode: error instanceof Error ? error.message.slice(0, 80) : 'query_plan_failed',
        });
        queries = sources.length === 0
          ? fallbackResearchQueries(context)
            .filter((query) => !attempts.some((attempt) => attempt.query === query))
          : [];
      }
      for (const query of queries) {
        let sourceFailure: string | null = null;
        try {
          const result = await searchFoundryPublicWeb({
            endpoint: options.endpoint,
            deployment: options.deployment,
            apiKey: options.apiKey,
            query,
            ...(options.fetch ? { fetch: options.fetch } : {}),
          });
          let acceptedForQuery = 0;
          for (const raw of result.sources) {
            if (!isRecord(raw) || typeof raw.url !== 'string') continue;
            const pageUrl = publicWebUrlKey(raw.url);
            if (!pageUrl || seenUrls.has(pageUrl)) continue;
            seenUrls.add(pageUrl);
            let text = '';
            let title = typeof raw.title === 'string' && raw.title.trim()
              ? raw.title.trim().slice(0, 300)
              : pageUrl;
            let finalUrl = pageUrl;
            try {
              const fetched = await fetchResearchPage(pageUrl, options);
              text = fetched.text;
              title = fetched.title || title;
              finalUrl = fetched.url;
            } catch (error) {
              sourceFailure = error instanceof PublicFetchError
                ? error.code
                : error instanceof DOMException && error.name === 'TimeoutError'
                  ? 'timeout'
                  : 'fetch_failed';
              continue;
            }
            if (!text.trim()) {
              sourceFailure ??= 'empty_source';
              continue;
            }
            sources.push({
              sourceId: `research-${sources.length + 1}`,
              title,
              url: finalUrl,
              text: text.trim().slice(0, 1_200),
              query,
            });
            acceptedForQuery += 1;
            if (acceptedForQuery >= 2 || sources.length >= 6) break;
          }
          attempts.push({
            query,
            status: acceptedForQuery > 0 ? 'completed' : sourceFailure ? 'failed' : 'empty',
            sourceCount: acceptedForQuery,
            errorCode: acceptedForQuery > 0 ? null : sourceFailure,
          });
        } catch (error) {
          attempts.push({
            query,
            status: 'failed',
            sourceCount: 0,
            errorCode: error instanceof FoundryResponseError
                ? `http_${error.status}`
                : error instanceof DOMException && error.name === 'TimeoutError'
                  ? 'timeout'
                  : 'web_search_failed',
          });
            if (error instanceof FoundryResponseError
              && [400, 401, 403, 404].includes(error.status)) break;
        }
        if (sources.length >= 6 || attempts.length >= 6) break;
      }
    }
    return { sources, attempts };
  } catch (error) {
    attempts.push({
      query: 'independent research plan',
      status: 'failed',
      sourceCount: 0,
      errorCode: error instanceof Error ? error.message.slice(0, 80) : 'query_plan_failed',
    });
    return { sources, attempts };
  }
}

function assertQuestionResearchProvenance(value: unknown, sources: readonly ResearchSource[]) {
  if (!isRecord(value) || value.schemaVersion !== 'interview-coach-judge-response/v2'
    || !isRecord(value.companyEvidence) || !Array.isArray(value.companyEvidence.provenance)) return;
  for (const provenance of value.companyEvidence.provenance) {
    if (!isRecord(provenance)) continue;
    const source = sources.find(({ sourceId }) => sourceId === provenance.sourceId);
    if (!source
      || provenance.basis !== 'researched'
      || provenance.claimId !== null
      || provenance.url !== source.url
      || provenance.title !== source.title
      || typeof provenance.evidence !== 'string'
      || !source.text.replace(/\s+/g, ' ').includes(provenance.evidence.replace(/\s+/g, ' ').trim())) {
      throw new TypeError('Question-judge provenance does not match independently searched content.');
    }
  }
}

function actualDeployment(value: unknown, phase: EvaluationPhase, deployment: string) {
  if (phase === 'candidate' || !isRecord(value)) return value;
  return { ...value, judgeModelId: deployment };
}

function providerSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(providerSchema);
  if (!isRecord(value)) return value;
  const oneOf = Array.isArray(value.oneOf) ? value.oneOf.filter(isRecord) : [];
  if (oneOf.length > 1 && oneOf.every((item) => item.type === 'object' && isRecord(item.properties))) {
    const propertyNames = Object.keys(oneOf[0].properties as JsonRecord);
    const properties = Object.fromEntries(propertyNames.map((name) => {
      const choices = oneOf.map((item) => (item.properties as JsonRecord)[name]).filter(isRecord);
      const types = [...new Set(choices.flatMap((choice) =>
        Array.isArray(choice.type) ? choice.type : typeof choice.type === 'string' ? [choice.type] : []))];
      const enums = [...new Set(choices.flatMap((choice) =>
        Array.isArray(choice.enum) ? choice.enum : choice.const !== undefined ? [choice.const] : []))];
      const sample = choices.find(Boolean);
      return [name, providerSchema({
        ...(sample ?? {}),
        ...(types.length ? { type: types.length === 1 ? types[0] : types } : {}),
        ...(enums.length ? { enum: enums } : {}),
        const: undefined,
        maxItems: undefined,
        minItems: undefined,
      })];
    }));
    return {
      type: 'object',
      additionalProperties: false,
      required: (oneOf[0].required as unknown[] | undefined) ?? [],
      properties,
    };
  }
  const inferredTypes = Array.isArray(value.enum)
    ? [...new Set(value.enum.map((item) => item === null ? 'null' : typeof item === 'number' ? 'number' : typeof item))]
    : value.const !== undefined
      ? [value.const === null ? 'null' : typeof value.const === 'number' ? 'number' : typeof value.const]
      : [];
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['format', 'allOf', 'oneOf', 'if', 'then', 'else', 'researchAttempts'].includes(key))
    .map(([key, item]) => [key, providerSchema(item)])
    .concat(!value.type && inferredTypes.length
      ? [['type', inferredTypes.length === 1 ? inferredTypes[0] : inferredTypes]]
      : []));
}

export class AutomaticFoundryResponder {
  private passes = 0;
  private readonly questionResearch = new Map<string, Promise<QuestionResearch>>();

  constructor(private readonly options: AutomaticProtocolOptions) {
    if (!options.endpoint || !options.deployment || !options.apiKey) {
      throw new TypeError('Automatic Foundry protocol requires configured credentials.');
    }
    if (!Number.isInteger(options.maxPasses) || options.maxPasses < 1 || options.maxPasses > 256) {
      throw new TypeError('Automatic protocol pass limit is invalid.');
    }
  }

  async respond<T>(
    request: unknown,
    validate: (value: unknown) => T,
  ): Promise<T> {
    this.passes += 1;
    if (this.passes > this.options.maxPasses) {
      throw new TypeError('Automatic protocol reached its safe pass limit.');
    }
    const phase = phaseForRequest(request);
    const legacyQuestionJudge = phase === 'question_judge'
      && isRecord(request)
      && request.schemaVersion === 'interview-coach-judge-request/v1';
    const companySpecified = phase === 'question_judge'
      && !legacyQuestionJudge
      && isRecord(request)
      && isRecord(request.context)
      && typeof request.context.company === 'string'
      && Boolean(request.context.company.trim());
    const researchKey = phase === 'question_judge' && !legacyQuestionJudge && isRecord(request)
      ? questionResearchKey(request)
      : null;
    let research: QuestionResearch = { sources: [], attempts: [] };
    if (researchKey !== null) {
      let pending = this.questionResearch.get(researchKey);
      if (!pending) {
        pending = findQuestionJudgeResearch(request as JsonRecord, this.options);
        this.questionResearch.set(researchKey, pending);
      }
      try {
        research = await pending;
        if (research.sources.length === 0) this.questionResearch.delete(researchKey);
      } catch (error) {
        this.questionResearch.delete(researchKey);
        throw error;
      }
    }
    const schema = JSON.parse(await readFile(
      path.join(this.options.schemaDirectory, responseSchemaFile(phase, request)),
      'utf8',
    )) as JsonRecord;
    const schemaValidator = new Ajv2020({ allErrors: true, strict: false, logger: false }).compile(schema);
    const definitions = isRecord(schema.$defs) ? schema.$defs : {};
    const branchDefinition = legacyQuestionJudge && isRecord(definitions.question)
      ? definitions.question
      : phase === 'final_judge' && isRecord(definitions.transcript)
        ? definitions.transcript
        : null;
    const transcriptBranches = branchDefinition && Array.isArray(branchDefinition.allOf)
      ? branchDefinition.allOf.filter(isRecord)
      : [];
    const providerSourceSchema = branchDefinition && transcriptBranches.length
      ? {
        ...transcriptBranches.at(-1),
        $defs: definitions,
      }
      : schema;
    const { $schema: _schemaUri, $id: _schemaId, ...responseSchema } =
      providerSchema(providerSourceSchema) as JsonRecord;
    const input = JSON.stringify(phase === 'question_judge'
      ? {
        request,
        independentPublicResearch: research.sources,
        researchAttempts: research.attempts,
        researchAttempted: companySpecified,
      }
      : request);
    const responseUrl = normalizeFoundryEndpoint(this.options.endpoint);
    let validationError: string | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await (this.options.fetch ?? globalThis.fetch)(responseUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'api-key': this.options.apiKey,
          authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify({
          model: this.options.deployment,
          store: false,
          instructions: promptInstructions(phase, attempt === 1 ? validationError : null),
          input,
          ...(phase === 'final_judge'
            ? {}
            : {
              text: {
                format: {
                  type: 'json_schema',
                  name: responseFormatName(phase),
                  strict: true,
                  schema: responseSchema,
                },
              },
            }),
          max_output_tokens: 8_192,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(RESPONSE_TIMEOUT_MS),
      });
      const responseBody = await response.text();
      if (!response.ok) {
        let providerDetail = '';
        try {
          const payload = JSON.parse(responseBody) as unknown;
          const providerError = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
          const rawCode = providerError && typeof providerError.code === 'string'
            ? providerError.code.trim().toLowerCase().slice(0, 64)
            : '';
          const code = SAFE_PROTOCOL_PROVIDER_CODES.has(rawCode) ? rawCode : '';
          const rawParam = providerError && typeof providerError.param === 'string'
            ? providerError.param.trim()
            : '';
          const param = rawParam.length <= 160
            && /^(?:model|max_output_tokens|tool_choice|tools|include|text(?:\.format)?|input(?:\[\d+\])?(?:\.[a-z0-9_-]+)*)$/i.test(rawParam)
            ? rawParam : '';
          providerDetail = [code, param]
            .filter(Boolean)
            .join(' ')
            .slice(0, 160);
        } catch {
          providerDetail = '';
        }
        const failure = adapterError(
          response.status,
          response.headers.get('x-request-id') ?? response.headers.get('apim-request-id'),
          providerDetail.split(' ')[0] || null,
          providerDetail.split(' ').slice(1).join(' ') || null,
        );
        throw failure;
      }
      let parsed: unknown;
      try {
        const payload = JSON.parse(responseBody) as unknown;
        const outputText = completedOutputText(payload);
        if (outputText === null) throw new TypeError('Foundry returned no completed protocol output.');
        parsed = JSON.parse(unwrapJsonCodeFence(outputText)) as unknown;
        parsed = actualDeployment(parsed, phase, this.options.deployment);
        if (phase === 'question_judge'
          && !legacyQuestionJudge
          && isRecord(parsed)
          && isRecord(parsed.companyEvidence)) {
          const dimensions = isRecord(parsed.dimensions) ? parsed.dimensions : null;
          const companyRelevance = dimensions && isRecord(dimensions.companyRelevance)
            ? dimensions.companyRelevance
            : null;
          if (research.sources.length === 0) {
            parsed = {
              ...parsed,
              dimensions: {
                ...(dimensions ?? {}),
                companyRelevance: {
                  ...(companyRelevance ?? {}),
                  score: null,
                  evidenceRefs: [],
                  uncertainty: companyRelevance && typeof companyRelevance.uncertainty === 'string'
                    ? companyRelevance.uncertainty
                    : 'Independent public research did not return usable company interview-style evidence.',
                  rationale: companyRelevance && typeof companyRelevance.rationale === 'string'
                    ? companyRelevance.rationale
                    : 'Company relevance is unscored because no usable public evidence was retrieved.',
                  classification: 'unknown',
                },
              },
              companyEvidence: {
                ...(parsed.companyEvidence as JsonRecord),
                status: 'unavailable',
                researchStatus: companySpecified ? 'completed' : 'not_attempted',
                provenance: [],
              },
            };
          } else if (parsed.companyEvidence.status === 'available'
            && Array.isArray(parsed.companyEvidence.provenance)
            && isRecord(parsed.dimensions)
            && isRecord(parsed.dimensions.companyRelevance)) {
            parsed = {
              ...parsed,
              dimensions: {
                ...(parsed.dimensions as JsonRecord),
                companyRelevance: {
                  ...parsed.dimensions.companyRelevance,
                  evidenceRefs: parsed.companyEvidence.provenance
                    .filter(isRecord)
                    .filter((source) => source.basis === 'researched'
                      && typeof source.sourceId === 'string')
                    .map((source) => `research:${source.sourceId}`),
                },
              },
            };
          }
          parsed = {
            ...(parsed as JsonRecord),
            companyEvidence: {
              ...(isRecord((parsed as JsonRecord).companyEvidence)
                ? (parsed as JsonRecord).companyEvidence as JsonRecord
                : {}),
              researchAttempts: research.attempts,
            },
          };
          assertQuestionResearchProvenance(parsed, research.sources);
        }
        if (!schemaValidator(parsed)) {
          throw new TypeError(`Foundry output failed the response schema: ${schemaValidator.errors
            ?.slice(0, 8)
            .map((error) => `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`)
            .join('; ') ?? 'unknown schema error'}.`);
        }
        return validate(parsed);
      } catch (error) {
        validationError = error instanceof Error ? error.message.slice(0, 1_500) : 'Output is invalid.';
        if (attempt === 1) break;
      }
    }
    throw new TypeError(
      `Automatic Foundry output failed the response contract after one repair attempt: ${validationError ?? 'unknown error'}`,
    );
  }
}
