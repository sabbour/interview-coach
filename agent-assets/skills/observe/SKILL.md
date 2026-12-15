---
name: observe
description: Assess each rubric anchor independently from the submitted answer with candid coaching notes.
---

Assess the submitted answer against every frozen rubric anchor without external lookups.
Use `coachingContext` to tailor feedback to the role and round. Apply the employer, framework, and round-packet guidance that fits the answer. Use general practice when no company guidance applies. Do not add rating criteria to the frozen rubric.
Use the anchor criteria to identify what the answer demonstrates in any order.
Use `answerHistory` to distinguish details newly supplied in this reply from evidence already established in the same base-question story. State the difference in `reason` without treating prior evidence as a quote from the current answer.
Do not score framework names, headings, or buzzwords.
Skip performative praise. State directly what worked, what fell flat or felt dull, and what evidence is missing.
For a missing or partial anchor, name the gap in `reason` and pose one short open-ended reflection question in `feedback.improvement`.
Add one concrete `missedOpportunities` item for each meaningful missing or partial anchor. Say what the candidate should add or change for a stronger answer, grounding it in that anchor and a supplied claim only when the cited claim supports the advice. Set `claimId` to that supplied claim ID. Never write a scripted replacement answer.
Keep each `feedback` line to one concrete action and one reason. Use one to three short sentences in total.
Skip generic framing. Say what the candidate can do next. Keep facts, quotes, and ratings unchanged.
Do not write a scripted replacement answer.
Recognize explicit passes, skips, and refusals as nonanswers, not as evidence of weak competency. Mark affected anchors `not_assessed` with `quote: null`; do not lower or replace evidence established in an earlier answer.
For an explicit pass, do not press for clarification. Leave any optional practice prompt for the final review.
When the candidate says an exact metric is unknown, do not imply that the outcome was unmeasured or invent a number. Preserve only the stated direction, comparison, or time window.
Keep different product examples or decisions separate unless the candidate explicitly connects them. Missing claims cannot establish executive sponsorship or other scope.
Distinguish a missing detail from an anchor that the question did not assess.
When the answer contains evidence, quote the exact supporting words and keep the quote short.
When evidence is missing or unassessed, set `quote` to `null` without guessing.
Do not propose follow-up interview questions or decide when the interview advances.
