import type { AgentOperation } from "./types.ts";

export const SPOKEN_OUTPUT_CONTRACT = [
  "Write the candidate-facing text so it sounds natural when spoken aloud.",
  "Use short active sentences and familiar words. Remove generic framing and coaching jargon.",
  "Give one concrete action or decision, and explain one concrete reason.",
  "Keep each question focused on one competency and one decision. Name the candidate's role and the business risk in the scenario.",
  "Do not start a question with \"Suppose\". Do not invent organizational actors or internal teams.",
  "Do not use consultant language such as \"deployment decision\", \"evidence bar\", \"automated reasoning team\", or \"operationalize\".",
  "Use exactly one question mark in each question. Keep any follow-up question in its own field, with at most two follow-ups.",
  "For Coach guidance, use one to three short sentences. Give one action and one reason. Do not open with \"My take\" or repeat abstract nouns.",
  "Apply the dehedge, simple-english, and humanizer rules to prose without changing technical facts or evidence.",
].join("\n");

const bannedQuestionStart = /^\s*suppose\b/i;
const bannedLanguage = /\b(?:automated reasoning team|deployment decision|evidence bar|operationalize|organizational actors?|meta[- ]coaching)\b/i;
const bannedCoachOpening = /^\s*(?:my take|bottom line|here(?:'| i)s the thing)\s*:/i;

function sentenceCount(value: string): number {
  return value
    .replace(/\b(?:Dr|Mr|Mrs|Ms)\./gi, "$& ")
    .split(/[.!?]+(?:\s+|$)/)
    .map((part) => part.trim())
    .filter(Boolean).length;
}

export function spokenQuestionIssue(text: unknown): string | null {
  if (typeof text !== "string" || !text.trim()) return "Spoken questions must contain text.";
  const value = text.trim();
  if (value.length > 600) return "Keep the spoken question to 600 characters or fewer.";
  if ((value.match(/\?/g) ?? []).length !== 1 || !value.endsWith("?")) {
    return "Use exactly one question mark, at the end of the spoken question.";
  }
  if (bannedQuestionStart.test(value)) {
    return "Replace the \"Suppose\" setup with a direct role-specific question.";
  }
  if (bannedLanguage.test(value)) {
    return "Replace the abstract jargon with words a candidate would hear in an interview.";
  }
  return null;
}

export function spokenCoachIssue(text: unknown): string | null {
  if (typeof text !== "string" || !text.trim()) return "Spoken Coach guidance must contain text.";
  const value = text.trim();
  if (value.length > 1_000) return "Keep spoken Coach guidance to 1000 characters or fewer.";
  if (sentenceCount(value) > 3) return "Keep spoken Coach guidance to one to three short sentences.";
  if ((value.match(/\?/g) ?? []).length > 1) {
    return "Ask no more than one question in Coach guidance.";
  }
  if (bannedCoachOpening.test(value) || bannedLanguage.test(value)) {
    return "Start with the action. Remove framing and abstract coaching jargon.";
  }
  const abstractionCount = value.match(/\b(?:decision|evidence|scope|trade-?off|framework)\b/gi)?.length ?? 0;
  if (abstractionCount > 2) {
    return "Use one concrete action instead of repeating abstract coaching nouns.";
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function spokenOutputIssue(
  operation: AgentOperation,
  value: unknown,
  schemaVersion?: string,
): string | null {
  const output = record(value);
  if (!output) return null;
  if (operation === "prepare" && Array.isArray(output.questions)) {
    for (const raw of output.questions) {
      const question = record(raw);
      if (!question) continue;
      const issue = spokenQuestionIssue(question.text);
      if (issue) return `Question "${String(question.id ?? "")}": ${issue}`;
    }
  }
  if (operation === "proposeProbe") {
    const followUp = record(output.followUp);
    return followUp ? spokenQuestionIssue(followUp.text) : null;
  }
  if (operation === "observe") {
    for (const field of ["strength", "improvement"] as const) {
      const feedback = record(output.feedback);
      if (feedback?.[field] === null || feedback?.[field] === undefined) continue;
      const issue = spokenCoachIssue(feedback[field]);
      if (issue) return `Coach ${field}: ${issue}`;
    }
    return null;
  }
  if (operation === "review" && schemaVersion === "coach-aside-v1") {
    return spokenCoachIssue(output.text);
  }
  if (operation === "review") {
    for (const field of ["keep", "change", "exercise"] as const) {
      if (!Array.isArray(output[field])) continue;
      for (const raw of output[field]) {
        const point = record(raw);
        if (!point) continue;
        const issue = spokenCoachIssue(point.text);
        if (issue) return `Coach ${field}: ${issue}`;
      }
    }
  }
  return null;
}

export function spokenCorrectionIssue(issue: string): string {
  return `${SPOKEN_OUTPUT_CONTRACT}\n\nRegenerate once. The previous output failed this style check: ${issue}`;
}
