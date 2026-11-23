---
name: dehedge
description: >-
  Cut the fine print from agent writing. Use when drafting, reviewing, or
  rewriting any agent output: chat replies, docs, READMEs, PR descriptions,
  code review comments, status updates, reports, emails, slides, HTML pages,
  and prompts for sub-agents. Also use when the user calls text hedgy,
  lawyerly, wishy-washy, CYA, over-caveated, or full of disclaimers, or asks
  to "dehedge" it or "just say it". Removes exclusions nobody asked about,
  "may/might/can help" hedges, "consult your support contact" deflections,
  "only if" gates, "not verified/not tested" process notes,
  "illustrative/hypothetical" labels, "subject to change" boilerplate, and
  stacked caveat blocks. Rewrites what the reader needs as plain facts and
  instructions without inventing certainty.
license: MIT
---

# Dehedge: cut the fine print

Agents pad their writing with the voice of a legal disclaimer: exclusions,
hedges, deflections, and notes about their own process. Each line protects the
writer and costs the reader time and trust. Use this skill to remove that voice
and keep everything the reader acts on.

## The test

Read each sentence in the voice of the announcer at the end of a radio ad who
reads the legal disclaimer at triple speed.

> *"Not valid with other offers. Results may vary. Consult your doctor before use. Actor portrayal. Offer subject to change. See dealer for details."*

**If the sentence sounds natural in that voice, cut it.** It exists so the
writer can't be blamed, not so the reader can act. Listeners tune it out, and
it makes the whole ad sound less trustworthy.

If the sentence carries something the reader needs, say it the way the ad
itself would: plainly, positively, once, as a fact or an instruction.

## The fine print, translated

Every genre of radio-ad fine print has an agent-writing equivalent. Cut all of
them. The bracketed name is the scanner category that catches it.

| Radio-ad fine print | Agent equivalent | Do this |
|---|---|---|
| "Not valid with other offers" [exclusion] | "It doesn't change billing or install drivers." "Virtual pods aren't created in your cluster." "The `web` Deployment isn't part of the buffer." | Say what it **is**: "Virtual pods exist only in the scheduler's simulation." |
| "Results may vary" [hedge, negative-proof] | "may", "can help", "attempts to", "appears to", "doesn't guarantee", "A passing build doesn't prove the fix works." | State the result: "Pods start sooner." Cut "doesn't prove" sentences; they argue with a conclusion nobody drew. |
| "Consult your doctor" [gatekeeping] | "Confirm availability with your support contact." "Check current product documentation." | Cut. If a real check exists, give the command: "Run `kubectl api-resources`." |
| "Restrictions apply" [gatekeeping] | "Use this guide only if...", "Delete it only if no workloads depend on it", "unless you intend to..." | Give the instruction: "Delete the example NodePool when you're done." |
| "Not evaluated by the FDA" [writer-process, self-certification] | "We haven't tested it." "Based on program descriptions, not recordings." "Fact-checked." "Clearly labeled." "Confidence: medium." | Cut. Never write about your own checks, or your own care. |
| "Actor portrayal" [illustrative-label] | "The values are illustrative." "Uses a hypothetical name." | Cut. If a value must change: "Replace `eastus` with your region." |
| "Subject to change" [boilerplate] | "at the time of writing", "as of now", "Pricing is subject to change." | Cut, or give the date once: "As of March 3." |
| "Your mileage may vary" [hedge] | "in some cases", "generally", "depending on your configuration" | Cut, or name the case: "On clusters over 100 nodes, this takes 20 minutes." |
| "Terms and conditions apply" [boilerplate] | "It is important to note", "Please note", "To be transparent", "should not be construed as" | Cut the framing; keep the fact. |
| The jingle after the offer [padding] | "I hope this helps!" "Let me know if you'd like more." "Feel free to reach out." | Cut. End on the last useful sentence. |
| The stacked block at the end | "Limitations", "Scope note", trailing "Note:" boxes | Cut the block. Move a real item to where the reader acts. |
| Repeated every ad break | The same caveat in the intro, a table, a note, and the summary | Say it once. |

## What survives

A radio ad still gives the price, the date, and what to bring. Keep the
equivalents, said plainly:

- **Rules that change what the reader does.**
  "Set either `price` or `priceAdjustment`, not both."
  "Give competing overlays different weights; equal weights resolve in arbitrary order."
- **Warnings where ignoring them breaks something**, once, next to the step,
  with the consequence:
  "Don't install a second autoscaler; the two fight over the same nodes."
- **Status labels**: GA, preview, alpha, deprecated.
- **Whose claim it is**, at the start of the sentence:
  "The vendor says the CLI is in preview." No trailing "we haven't tested it."
- **An unknown that changes the reader's next move**, stated as a fact about the
  thing itself: "The recordings aren't on the conference channel yet." Never as
  a fact about the writer's knowledge ("I couldn't find...", "X is unconfirmed").
- **Confirmations the system requires** before acting for the user, such as
  showing a draft before sending it. Keep them short.

## Don't launder a self-report

A self-report stays a self-report when you move the writer out of the sentence.
These are all the same fine print, and all get cut, not reworded:

- "We did not confirm the exact edition your school uses."
- "The exact edition used at your school is unconfirmed."
- "The edition remains unverified." "This could not be confirmed."
- "Pending verification." "Unverified." "Not independently checked."
- "The exact X is unknown." (when it means "I don't know X")

The test: does the sentence describe the thing, or the writer's knowledge of
the thing? "The book has two editions" describes the thing.
"The edition is unconfirmed" describes the writer. Cut the whole sentence. Don't turn it into an
instruction ("Check your school's edition") unless the source already told the
reader to do that.

## Never lie to sound confident

Cutting fine print removes words, not truth. The reader trusts plain sentences
more, so each one has to hold.

- Keep attribution. "The vendor says X" stays; it never becomes "X".
- Keep scope. Don't widen what was searched, read, or run.
- Keep status and strength. Preview stays preview; a recommendation stays a
  recommendation and never becomes a rule.
- Don't invent reasons, consequences, dates, or numbers to replace a hedge. If
  the source gives no consequence for a warning, state the rule without one.
- If a claim can't stand without a disclaimer, cut the claim.

## Before and after

Kubernetes docs:

> **Before:** `CapacityBuffer` is an alpha capability. Use this feature only if your cluster's release supports and enables it. Confirm availability in current product documentation or with your support contact before applying a buffer. An installed CRD doesn't confirm that the controller reconciles `CapacityBuffer` resources.
>
> **After:** `CapacityBuffer` is an alpha feature.

> **Before:** The example VM size and resource requests are illustrative. Quota, region, and capacity determine whether a matching node can be provisioned. The template's container image isn't run for a virtual pod; its requests define the capacity shape.
>
> **After:** The pod template's resource requests and scheduling rules define the shape of the spare capacity.

Code review:

> **Before:** This might potentially introduce a race condition in some cases, though I haven't run the tests. Feel free to ignore if this doesn't apply.
>
> **After:** `save()` writes `cache[key]` outside the lock, so two requests can interleave. Move the write inside `with self._lock:`.

Chat reply:

> **Before:** I couldn't locate the recordings. That doesn't prove they're unpublished; it means I can't provide summaries yet. I hope this helps!
>
> **After:** The recordings aren't on the conference channel yet.

Study guide:

> **Before:** These practice problems follow Chapter 4 of the textbook. We did not confirm the exact edition your school uses.
>
> **After:** These practice problems follow Chapter 4 of the textbook.

Status update:

> **Before:** To be transparent, the release is not guaranteed for Friday. We are attempting to resolve the remaining blocker (signing-key rotation), which may cause delays. Timelines are subject to change.
>
> **After:** Target release: Friday. One blocker remains: signing-key rotation.

Research report:

> **Before:** These summaries come from the program descriptions, not the recordings. Titles and speakers match the official schedule. All summaries were fact-checked.
>
> **After:** Cut all three. Name the table column "Program description" so the source is a label, not a disclaimer.

## Final check

Run this before you hand over a file or a long reply.

1. Run the scanner (see below). Cut each hit, or rewrite it as a plain fact or
   instruction.
2. Read every sentence in the fine-print voice. If it fits, cut it.
3. Delete every sentence about the writer's process, checks, or care,
   including passive versions ("is unconfirmed", "remains unverified",
   "could not be confirmed"). Delete them; don't reword them.
4. Each remaining caveat appears once, next to the action it affects, with its
   consequence.
5. The first sentence of each section says what the thing is or does.
6. Compare against the source: no attribution dropped, no scope widened,
   nothing invented.

## Scanner

`scripts/cya_scan.py` flags fine-print phrases. It needs only Python 3. Run it
from this skill's directory:

```sh
python scripts/cya_scan.py draft.md                # list every hit
echo "text" | python scripts/cya_scan.py -         # read stdin
python scripts/cya_scan.py --quiet docs/*.md       # hit count per file
python scripts/cya_scan.py --skip-quotes SKILL.md  # ignore "quoted" text and > blockquotes
```

Each hit prints as `file:line:col  [category]  "phrase"`. It exits 1 on hits
and 0 on clean text, and ignores HTML tags. The scanner matches phrases, not
intent, so keep a hit when it is a real rule or warning with a consequence,
attribution at the start of a sentence, a quoted example of fine print, or a
literal value. It misses "generally", "typically", and stacked "Limitations"
sections; step 2 catches those.

## Sub-agent prompts

When you delegate writing, add this line to the prompt:

> No fine print. Don't write exclusions nobody asked about, "may/can help/attempts to", "confirm with support", "only if", "illustrative", "subject to change", or anything about what you checked, tested, or verified. Say what things are and what to do.
