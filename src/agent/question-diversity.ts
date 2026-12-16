import type { AgentOperation } from "./types.ts";

// Lexical checks derived from the questions themselves and the role title.
// They keep one opening or scenario from repeating across a question history.

interface QuestionLike {
  id?: unknown;
  text?: unknown;
}

interface QuestionDiversityContext {
  role?: string | null;
  level?: string | null;
  mode?: string | null;
  previousQuestions?: readonly QuestionLike[];
}

const RECENT_WINDOW = 5;

const DETERMINERS = new Set([
  "a", "an", "the", "another", "your", "my", "our", "some", "one", "any", "this", "that",
]);

const FUNCTION_WORDS = new Set([
  "a", "about", "above", "after", "again", "against", "all", "also", "am", "an", "and",
  "another", "any", "are", "as", "at", "be", "because", "been", "before", "being", "below",
  "between", "both", "but", "by", "can", "could", "did", "do", "does", "doing", "done", "down",
  "during", "each", "either", "else", "even", "ever", "every", "few", "for", "from", "further",
  "get", "got", "had", "has", "have", "having", "he", "her", "here", "his", "how", "i", "id",
  "if", "im", "in", "into", "is", "it", "its", "ive", "just", "let", "lets", "like", "me",
  "more", "most", "much", "must", "my", "no", "nor", "not", "now", "of", "off", "on", "once",
  "one", "only", "or", "other", "our", "out", "over", "own", "per", "please", "rather",
  "really", "same", "she", "should", "so", "some", "something", "someone", "still", "such",
  "than", "that", "thats", "the", "their", "them", "then", "there", "these", "they", "thing",
  "things", "this", "those", "through", "to", "too", "under", "until", "up", "upon", "us",
  "very", "via", "was", "way", "we", "were", "what", "whats", "when", "where", "whether",
  "which", "while", "who", "whom", "whose", "why", "will", "with", "within", "without",
  "would", "yet", "you", "youd", "youre", "youve", "your", "yours", "yourself",
]);

// Words that frame an interview prompt rather than say what it is about.
const FRAME_WORDS = stems([
  "tell", "walk", "describe", "explain", "share", "talk", "give", "example", "time", "recent",
  "recently", "past", "last", "specific", "particular", "situation", "moment", "experience",
  "think", "kind", "sort", "want", "go", "went", "happen", "make", "made", "making", "take",
  "took", "taking", "work", "role", "personally", "say", "said", "know", "ask", "use", "used",
  "using", "look", "back", "able", "new", "question",
]);

// Job-title vocabulary. A role's domain is what remains of its title after these words.
const ROLE_TITLE_WORDS = stems([
  "manager", "management", "engineer", "engineering", "developer", "development", "lead",
  "leader", "leadership", "head", "director", "principal", "staff", "senior", "sr", "junior",
  "jr", "associate", "intern", "chief", "officer", "vp", "vice", "president", "specialist",
  "analyst", "scientist", "architect", "consultant", "designer", "owner", "coordinator",
  "administrator", "admin", "representative", "member", "product", "program", "project",
  "technical", "pm", "tpm", "em", "swe", "sde", "i", "ii", "iii", "iv", "level", "team",
]);

const PLAN_HINT = "Plan the set as a whole: vary the opening, scenario, evidence type, and competency.";

function stems(words: readonly string[]) {
  return new Set(words.map(stem));
}

function tokens(text: string): string[] {
  return text
    .toLocaleLowerCase("en-US")
    .replace(/[’']/g, "")
    .replace(/(\p{L})[-‐‑](?=\p{L})/gu, "$1")
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ss")) return word;
  for (const suffix of ["ingly", "edly", "ing", "ed", "es", "e", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) return word.slice(0, -suffix.length);
  }
  return word;
}

function contentTerms(text: string): Set<string> {
  return new Set(tokens(text)
    .filter((word) => !FUNCTION_WORDS.has(word))
    .map(stem)
    .filter((term) => !FRAME_WORDS.has(term)));
}

function openingWords(text: string, count: number): string | null {
  const words = tokens(text).filter((word) => !DETERMINERS.has(word));
  return words.length >= 3 ? words.slice(0, count).join(" ") : null;
}

/** The first four words of a question, ignoring articles and determiners. */
function questionOpening(text: string): string | null {
  return openingWords(text, 4);
}

/** Terms left in the role title after job-title and level words; they name the role's domain. */
function roleFocusTerms(role: string | null | undefined, level?: string | null): string[] {
  const levelTerms = new Set(tokens(level ?? "").map(stem));
  return [...contentTerms(role ?? "")]
    .filter((term) => !ROLE_TITLE_WORDS.has(term) && !levelTerms.has(term));
}

/** The role-title words that name the role's domain, in their original form. */
export function roleFocusPhrase(role: string | null | undefined, level?: string | null): string {
  const focus = new Set(roleFocusTerms(role, level));
  const words = (role ?? "").split(/[^\p{L}\p{N}'’‐‑-]+/u)
    .filter((word) => tokens(word).some((token) => focus.has(stem(token))));
  return [...new Set(words)].join(" ");
}

function termMatches(term: string, focus: string) {
  if (term === focus) return true;
  return Math.min(term.length, focus.length) >= 4 && (term.startsWith(focus) || focus.startsWith(term));
}

interface Entry {
  label: string;
  text: string;
}

function entries(questions: readonly QuestionLike[], fallback: string): Entry[] {
  return questions.flatMap((question, index) => {
    if (typeof question?.text !== "string" || !question.text.trim()) return [];
    const id = typeof question.id === "string" && question.id.trim() ? question.id : null;
    return [{ label: id ? `question "${id}"` : `${fallback} ${index + 1}`, text: question.text }];
  });
}

function sameScenario(first: Set<string>, second: Set<string>) {
  const shared = [...first].filter((term) => second.has(term));
  return shared.length >= 2
    && shared.length / Math.min(first.size, second.size) >= 0.75
    && shared.length / Math.max(first.size, second.size) >= 0.5
    ? shared
    : null;
}

function capitalize(value: string) {
  return value.charAt(0).toLocaleUpperCase("en-US") + value.slice(1);
}

/**
 * Finds the first new question that reuses an opening or scenario from the complete prior
 * history, or whose opener leads most recent questions. Shared role-domain terms are never
 * evidence of a repeat; they only shape the repair guidance.
 */
export function questionSetIssue(
  questions: readonly QuestionLike[],
  context: QuestionDiversityContext = {},
): string | null {
  if (context.mode === "case") return null;
  const previous = entries(context.previousQuestions ?? [], "previous question");
  const sequence = [...previous, ...entries(questions, "question")];
  const focus = roleFocusTerms(context.role, context.level);
  const focusPhrase = roleFocusPhrase(context.role, context.level);
  const hint = focusPhrase
    ? `${PLAN_HINT} The role's domain (${focusPhrase}) can shape context, but mix in broader questions.`
    : PLAN_HINT;
  const scenarioTerms = (text: string) => new Set([...contentTerms(text)]
    .filter((term) => !focus.some((item) => termMatches(term, item))));

  for (let index = previous.length; index < sequence.length; index += 1) {
    const current = sequence[index];
    const opening = questionOpening(current.text);
    const terms = scenarioTerms(current.text);
    for (const other of sequence.slice(0, index)) {
      if (opening && questionOpening(other.text) === opening) {
        return `${capitalize(current.label)} reuses the opening "${opening}" from ${other.label}. Start it differently and ask about a different situation. ${hint}`;
      }
      const shared = sameScenario(terms, scenarioTerms(other.text));
      if (shared) {
        return `${capitalize(current.label)} repeats the scenario of ${other.label} (${shared.join(", ")}). Ask about a different situation or competency. ${hint}`;
      }
    }

    const window = sequence.slice(Math.max(0, index - RECENT_WINDOW + 1), index + 1);
    const opener = openingWords(current.text, 3);
    const sameOpener = opener ? window.filter((entry) => openingWords(entry.text, 3) === opener) : [];
    if (sameOpener.length >= 3 && sameOpener.length * 2 > window.length) {
      return `${sameOpener.length} of the last ${window.length} questions open with "${opener}" (${sameOpener.map((entry) => entry.label).join(", ")}). Vary how ${current.label} opens. ${hint}`;
    }
  }
  return null;
}

/** Keeps a follow-up chain from reusing the opening of its base question or earlier probes. */
function probeOpeningIssue(text: unknown, chain: readonly string[]): string | null {
  if (typeof text !== "string" || !text.trim()) return null;
  const opening = questionOpening(text);
  if (opening && chain.some((question) => questionOpening(question) === opening)) {
    return `The follow-up reuses the opening "${opening}" from an earlier question in this chain. Pick up on what the candidate said with a different opening.`;
  }
  const opener = openingWords(text, 3);
  const window = [...chain.slice(-(RECENT_WINDOW - 1)), text];
  const sameOpener = opener ? window.filter((question) => openingWords(question, 3) === opener) : [];
  if (sameOpener.length >= 3 && sameOpener.length * 2 > window.length) {
    return `The follow-up opens with "${opener}" like ${sameOpener.length - 1} earlier questions in this chain. Vary the opening.`;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function questionText(value: unknown): string | null {
  const text = record(value)?.text;
  return typeof text === "string" && text.trim() ? text : null;
}

/** Applies the diversity checks to prepare or probe output, using the model input as history. */
export function questionDiversityIssue(
  operation: AgentOperation,
  output: unknown,
  input: unknown,
): string | null {
  const value = record(output);
  const request = record(input);
  if (!value || !request) return null;
  if (operation === "prepare" && Array.isArray(value.questions)) {
    return questionSetIssue(value.questions as QuestionLike[], {
      role: typeof request.role === "string" ? request.role : null,
      level: typeof request.level === "string" ? request.level : null,
      mode: typeof request.mode === "string" ? request.mode : null,
      previousQuestions: Array.isArray(request.previousQuestions)
        ? request.previousQuestions as QuestionLike[]
        : [],
    });
  }
  if (operation === "proposeProbe") {
    const followUp = record(value.followUp);
    if (!followUp) return null;
    const history = record(request.answerHistory);
    const chain = [
      questionText(history?.baseQuestion),
      ...(Array.isArray(history?.priorTurns)
        ? history.priorTurns.map((turn) => questionText(record(turn)?.question))
        : []),
      questionText(record(request.turn)?.question),
    ].filter((text): text is string => text !== null);
    return probeOpeningIssue(followUp.text, [...new Set(chain)]);
  }
  return null;
}
