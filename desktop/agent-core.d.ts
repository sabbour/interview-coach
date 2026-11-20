export * from '../src/agent/types.ts';

import type { AgentAdapters, AgentBundle, AgentErrorCode, InterviewAgent } from '../src/agent/types.ts';

export declare class AgentAdapterError extends Error {
  readonly code: AgentErrorCode;
  readonly retryable: boolean;
  constructor(code: AgentErrorCode, messageOrRetryable: string | boolean, retryable?: boolean);
}

export declare function createAgent(adapters: AgentAdapters, bundle: AgentBundle): InterviewAgent;
export declare function loadAgentBundle(directory: string): Promise<AgentBundle>;
