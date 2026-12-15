import type { AgentOperation, SourcedClaim } from "./types.ts";

export const INTERVIEWER_VOICE = [
  "Sound like an interviewer in this round. Ask about real work when the round calls for it.",
  "Use natural openings such as 'Tell me about', 'Walk me through', or 'Describe'. Contractions and spoken modals are welcome.",
  "Write one spoken prompt ending with a period or question mark. Use up to two question marks for closely related asks.",
  "Keep unrelated asks for later turns. Do not turn a real candidate project into an invented puzzle.",
  "In a base question or answer guide, do not give away a candidate's problem framing, solution, technology choice, trade-off, root cause, or metrics. Ask what the candidate personally did.",
  "For a probe, pick up on something the candidate actually said. Do not invent a new scenario.",
].join("\n");

export const COACH_VOICE = [
  "Sound like a coach talking to one person. Give a concrete action and a reason without a stock opening or praise.",
  "Use one to three short sentences for per-turn feedback. For a suggested approach, use short bullets and stay within about 150 words.",
  "Keep company and candidate facts, exact quotes, IDs, and ratings unchanged.",
].join("\n");

const stockCoachOpening = /^(?:my take|bottom line|here(?:['’]s| is) the thing)\s*:/i;
const stockPuzzle = /\boperationalize a deployment decision\b/i;

function sentenceCount(value: string): number {
  return value
    .replace(/\b(Dr|Mr|Mrs|Ms)\./gi, "$1")
    .split(/[.!?]+(?:\s+|$)/)
    .map((part) => part.trim())
    .filter(Boolean).length;
}

export function spokenQuestionIssue(text: unknown): string | null {
  if (typeof text !== "string" || !text.trim()) return "Spoken questions must contain text.";
  const value = text.trim();
  if (value.length > 600) return "Keep the spoken question to 600 characters or fewer.";
  if (!/[.?]$/.test(value) || /\?{2,}|[\r\n]/.test(value)
    || (value.match(/\?/g) ?? []).length > 2 || sentenceCount(value) > 3) {
    return "Use one spoken prompt, not a list of questions. End with a period or question mark.";
  }
  if (stockPuzzle.test(value)) {
    return "Replace the stock scenario with a prompt that fits this interview round.";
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
  if (stockCoachOpening.test(value)) return "Start with the action instead of a stock opening.";
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function words(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function spoilerPhrases(claims: readonly SourcedClaim[]) {
  return claims.flatMap((claim) => {
    if (claim?.packetKind !== "candidate_experience" || claim.packetField === "project"
      || typeof claim.text !== "string" || typeof claim.quote !== "string") return [];
    const label = words(claim.text);
    const quote = words(claim.quote);
    const phrases = [
      ...(label.length > 0 ? [label.join(" ")] : []),
      ...(quote.length > 0 && quote.length <= 4 ? [quote.join(" ")] : []),
      ...quote.slice(3).map((_, index) => quote.slice(index, index + 4).join(" ")),
    ];
    return phrases.filter(Boolean);
  });
}

export function spokenOutputIssue(
  operation: AgentOperation,
  value: unknown,
  schemaVersion?: string,
  suppliedClaims: readonly SourcedClaim[] = [],
): string | null {
  const output = record(value);
  if (!output) return null;
  if (operation === "prepare" && Array.isArray(output.questions)) {
    const spoilers = spoilerPhrases(suppliedClaims);
    for (const raw of output.questions) {
      const question = record(raw);
      if (!question) continue;
      const issue = spokenQuestionIssue(question.text);
      if (issue) return `Question "${String(question.id ?? "")}": ${issue}`;
      const anchors = Array.isArray(question.anchors) ? question.anchors.flatMap((anchor) => {
        const item = record(anchor);
        return [item?.label, item?.coveredWhen, item?.partialWhen];
      }) : [];
      const visibleText = [question.text, ...anchors].filter((text): text is string => typeof text === "string")
        .map((text) => ` ${words(text).join(" ")} `);
      if (spoilers.some((phrase) => visibleText.some((text) => text.includes(` ${phrase} `)))) {
        return "Remove the candidate's specific choices or results from the base question and guide. Ask for the evidence without giving it away.";
      }
    }
  }
  if (operation === "proposeProbe") {
    const followUp = record(output.followUp);
    return followUp ? spokenQuestionIssue(followUp.text) : null;
  }
  if (operation === "observe") {
    let sentences = 0;
    for (const field of ["strength", "improvement"] as const) {
      const feedback = record(output.feedback);
      if (feedback?.[field] === null || feedback?.[field] === undefined) continue;
      const issue = spokenCoachIssue(feedback[field]);
      if (issue) return `Coach ${field}: ${issue}`;
      sentences += sentenceCount(feedback[field] as string);
    }
    for (const item of Array.isArray(record(output.feedback)?.missedOpportunities)
      ? record(output.feedback)!.missedOpportunities as unknown[]
      : []) {
      const opportunity = record(item);
      if (!opportunity) continue;
      const issue = spokenCoachIssue(opportunity.text);
      if (issue) return `Coach missed opportunity: ${issue}`;
    }
    return sentences > 3 ? "Keep Coach feedback to one to three sentences in total." : null;
  }
  if (operation === "review" && schemaVersion === "coach-aside-v1") {
    const text = typeof output.text === "string" ? output.text.trim() : "";
    if (!text) return "Coach guidance must contain text.";
    if (text.split(/\s+/).length > 160) return "Keep Coach guidance to about 150 words.";
    return stockCoachOpening.test(text) ? "Start with the advice instead of a stock opening." : null;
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
    for (const raw of Array.isArray(output.rewrites) ? output.rewrites : []) {
      const rewrite = record(raw);
      if (!rewrite) continue;
      if (typeof rewrite.text === "string" && rewrite.text.trim().split(/\s+/).length > 140) {
        return "Keep each final model rewrite to 30–60 seconds.";
      }
    }
  }
  return null;
}

export function spokenVoice(operation: AgentOperation): string {
  if (operation === "research") return "";
  return operation === "prepare" || operation === "proposeProbe" ? INTERVIEWER_VOICE : COACH_VOICE;
}

export function spokenCorrectionIssue(operation: AgentOperation, issue: string): string {
  return `${spokenVoice(operation)}\n\nRegenerate once. Correct this issue: ${issue}`;
}
