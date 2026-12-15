export * from '../src/agent/types.ts';

import type { AgentAdapters, AgentBundle, AgentErrorCode, InterviewAgent, JsonSchema } from '../src/agent/types.ts';

export declare class AgentAdapterError extends Error {
  readonly code: AgentErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  constructor(
    code: AgentErrorCode,
    messageOrRetryable: string | boolean,
    retryable?: boolean,
    retryAfterMs?: number,
  );
}

export declare function createAgent(
  adapters: AgentAdapters,
  bundle: AgentBundle,
  outputCorrection?: import('../src/agent/types.ts').ResponsesRequest['outputCorrection'],
): InterviewAgent;
export declare function loadAgentBundle(directory: string): Promise<AgentBundle>;
export declare function validateAgentManifest(value: unknown): import('../src/agent/types.ts').AgentManifest;
export declare const MAX_EXCERPT_CHARACTERS: number;
export declare const MAX_TOTAL_CHARACTERS: number;
export declare function alignedQuestionText(
  question: Pick<import('../src/agent/types.ts').PracticeQuestion, 'text' | 'anchors'>,
): string;
export declare function recoverCanonicalQuote(sourceText: string, quote: string): string | undefined;
export declare function resolveJsonSchema(schema: JsonSchema): JsonSchema;
export declare function validateJsonValue(value: unknown, schema: JsonSchema, path?: string): string | undefined;
export declare const COACH_VOICE: string;
export declare const INTERVIEWER_VOICE: string;
export declare function spokenCorrectionIssue(operation: import('../src/agent/types.ts').AgentOperation, issue: string): string;
export declare function spokenOutputIssue(
  operation: import('../src/agent/types.ts').AgentOperation,
  value: unknown,
  schemaVersion?: string,
  suppliedClaims?: readonly import('../src/agent/types.ts').SourcedClaim[],
): string | null;
