# Dehedge

Dehedge is an agent skill that cuts the fine print from agent writing. Agents
pad replies, docs, PR descriptions, and status updates with hedges, exclusions,
deflections, and notes about their own process. Dehedge removes that voice and
rewrites what the reader needs as plain facts and instructions. It includes a
scanner that flags fine-print phrases, written in plain Python 3 with no
dependencies.

## Install

Clone this repo as `dehedge` under the skill directory your agent reads. For
Claude Code:

```sh
git clone https://github.com/sabbour/dehedge ~/.claude/skills/dehedge
```

For other agents, clone, copy, or symlink it into the matching directory:

- Codex: `~/.codex/skills/dehedge/`
- Claude Code: `~/.claude/skills/dehedge/`
- Project-local Claude Code: `.claude/skills/dehedge/`
- GitHub Copilot CLI: `~/.copilot/skills/dehedge/`
- Project-local GitHub Copilot: `.github/skills/dehedge/`

Invoke it as `$dehedge` in Codex or `/dehedge` in Claude Code and GitHub
Copilot CLI. The skill description also triggers it when you ask an agent to
make text less hedgy, lawyerly, or over-caveated.

## The test

Picture the announcer at the end of a radio ad who reads the legal disclaimer
at triple speed:

> "Not valid with other offers. Results may vary. Consult your doctor. Actor portrayal. Subject to change."

Read each sentence of the draft in that voice. If it sounds natural, cut it:
it exists so the writer can't be blamed, and readers tune it out. If it carries
something the reader needs, say it the way the ad itself would, plainly and
once.

## Scope

Dehedge cuts exclusions nobody asked about, hedge words and weak verbs,
"consult your support contact" deflections, "only if" gates, notes about what
the writer checked or tested, "illustrative" labels, "subject to change"
boilerplate, padding, and stacked caveat blocks.

It keeps real rules, warnings with a consequence, status labels such as
preview and GA, attribution at the start of a sentence, unknowns that change
the reader's next move, and confirmations the system requires before acting.

It never trades truth for confidence. Attribution stays, scope stays, status
labels stay, and the agent adds no reasons, consequences, dates, or numbers
that the source lacks. A claim that needs a disclaimer to stand gets cut.

## Scanner

```sh
python scripts/cya_scan.py draft.md               # list every hit
echo "This may help." | python scripts/cya_scan.py -
python scripts/cya_scan.py --quiet docs/*.md      # hit count per file
python scripts/cya_scan.py --skip-quotes SKILL.md # ignore quoted examples
```

Each hit prints as `file:line:col  [category]  "phrase"`. The script exits 1
on hits and 0 on clean text, so it fits CI and pre-commit hooks.

## Examples

Each row pairs an excerpt of typical agent output with the same passage after dehedging.

| Context | Before | After |
|---|---|---|
| [Coding agent summary](examples/01-coding-agent-summary.md) | "However, I wasn't able to run the full test suite because the integration tests require a running Postgres instance, so you may want to verify this in CI before merging. Please note that this fix may not cover all edge cases, particularly events that arrive without an idempotency key." | "The integration tests need a running Postgres instance and haven't run yet; run them in CI before merging. Events that arrive without an idempotency key are a remaining edge case." |
| [Chat answer](examples/02-research-answer.md) | "Assuming a 4.00% APY that stays constant, $10,000 would grow to approximately $12,166.53 after five years, or about $2,167 in interest. However, results may vary, since savings account APYs are variable and can change at any time." | "At a constant 4.00% APY, $10,000 grows to $12,166.53 after five years: about $2,167 in interest. Savings APYs are variable and can change at any time." |
| [API docs](examples/03-api-docs.md) | "Failed deliveries may be retried up to 8 times with exponential backoff, starting at 30 seconds. The retry schedule shown here is illustrative and subject to change. Retries can help reduce missed events, but they don't change billing, guarantee delivery, or modify event payloads." | "Failed deliveries are retried up to 8 times with exponential backoff, starting at 30 seconds." |
| [Code review](examples/04-code-review.md) | "I could be wrong, but this might potentially cause issues in some cases. It looks like `parseDate()` is now called inside the loop on line 84, so for a 10k-row import we'd be constructing a new `Intl.DateTimeFormat` on every iteration, which could possibly be slow." | "Non-blocking. `parseDate()` now runs inside the loop on line 84, so a 10k-row import constructs a new `Intl.DateTimeFormat` on every iteration, which is slow. Hoist the formatter above the loop." |
| [Status update](examples/05-status-update.md) | "Their public pricing page lists $42 per seat per month for the Team tier, but this is subject to change, and I'd recommend confirming directly with their sales team. I expect to have the remaining six vendors done by Friday, timeline permitting." | "Larkspur's public pricing page lists $42 per seat per month for the Team tier. I expect to finish the remaining six vendors by Friday." |
| [Data analysis](examples/06-data-analysis.md) | "However, it's important to remember that correlation doesn't imply causation, and these results should be interpreted with caution. The sample may not be representative, since onboarding calls were only offered on Pro and Enterprise plans, which already churn less (8.9% overall vs. 15.2% on Basic). Within Pro alone, the gap narrows to 7.4% vs. 10.8%." | "Onboarding calls were offered only on Pro and Enterprise, which already churn less (8.9% overall vs. 15.2% on Basic). Within Pro alone, the gap narrows to 7.4% vs. 10.8%." |

See [`examples/`](examples/) for the full text of each rewrite, what changed, word counts, and scanner counts.
## Package contents

- `SKILL.md`: the skill instructions, fine-print table, examples, and final check.
- `scripts/cya_scan.py`: the scanner.
- `examples/`: before-and-after rewrites.

## License

MIT. See [LICENSE](LICENSE).
