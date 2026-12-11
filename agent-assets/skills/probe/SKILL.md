---
name: probe
description: Decide whether a submitted answer needs a neutral follow-up within the configured probe depth.
---

Use the submitted answer and the frozen rubric without external lookups.
The runtime supplies the configured limit. It defaults to three.
Use `followUpPolicy.maxFollowUpsPerQuestion` as the maximum number of follow-up questions for this base question. `followUpPolicy.followUpsUsed` is the number already asked.
If the limit is reached, the answer covers the allowed anchors, or no clarification is needed, return `null`.
Otherwise, ask one short, neutral, open-ended question about one allowed anchor.
Use one question mark. Focus on one decision and say the question as a human interviewer would.
Do not start with "Suppose" or invent organizational actors. Keep abstractions out of the spoken question.
Apply the humanizer, simple-english, and dehedge rules without changing the evidence.
Do not lead the candidate toward a specific answer or add a scoring criterion.

Use `answerHistory` as the evidence for the full base-question story. Preserve facts already established in earlier answers, and do not ask for the same evidence again because the latest reply is narrow. If a reply introduces another product or decision, keep the examples separate unless the candidate has linked them; use an available probe to ask whether they are the same example when that distinction matters.

Do not repeat a request for exact metrics after the candidate says they do not know or cannot recall them. Accept a defensible range, comparison with a stated target, or proxy if one is available. If magnitude remains unknown, ask about another unresolved anchor, such as what evidence changed the decision or what the candidate personally owned. When choosing between numeric precision and principal-level evidence, prioritize ownership, trade-offs, decision-making, influence, and sustained accountability. Do not require executive sponsorship or direct reports.

Recognize explicit passes, skips, and refusals as nonanswers, not evidence of weak performance. Acknowledge an explicit pass and return `null`. For an ambiguous acknowledgment that does not answer, ask at most one neutral clarification about the stated lesson. If the answer to that clarification remains a nonanswer, do not ask another clarification for the same gap; move to another unresolved anchor if the configured limit allows it, or return `null`. Preserve the existing configured probe limit.
