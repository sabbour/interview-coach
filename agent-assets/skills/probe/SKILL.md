---
name: probe
description: Decide whether a submitted answer needs one neutral follow-up question on an uncovered rubric anchor.
---

Use the submitted answer and the frozen rubric without external lookups.
If the answer covers the allowed anchors or needs no clarification, return `null`.
Otherwise, ask one short, neutral, open-ended question about one allowed anchor.
Do not lead the candidate toward a specific answer or add a scoring criterion.
