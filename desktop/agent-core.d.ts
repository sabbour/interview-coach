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
export declare function questionDiversityIssue(
  operation: import('../src/agent/types.ts').AgentOperation,
  output: unknown,
  input: unknown,
): string | null;
export declare function questionSetIssue(
  questions: readonly { id?: unknown; text?: unknown }[],
  context?: {
    role?: string | null;
    level?: string | null;
    mode?: string | null;
    previousQuestions?: readonly { id?: unknown; text?: unknown }[];
  },
): string | null;
export declare function roleFocusPhrase(role: string | null | undefined, level?: string | null): string;
