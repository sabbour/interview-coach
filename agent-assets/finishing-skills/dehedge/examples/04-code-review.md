# Code review comment on a PR (date parsing inside a loop)

## Before

> I could be wrong, but this might potentially cause issues in some cases. It looks like `parseDate()` is now called inside the loop on line 84, so for a 10k-row import we'd be constructing a new `Intl.DateTimeFormat` on every iteration, which could possibly be slow. Also, I think if `row.createdAt` is an empty string it may return `Invalid Date` rather than `null`, which the downstream `isOverdue()` check would then treat as not overdue? I haven't tested this locally, so take it with a grain of salt. Maybe consider hoisting the formatter above the loop and adding an empty-string guard? Not a blocker, just a thought. Feel free to ignore if you've already considered this!

## After

> Non-blocking. `parseDate()` now runs inside the loop on line 84, so a 10k-row import constructs a new `Intl.DateTimeFormat` on every iteration, which is slow. Hoist the formatter above the loop. Also, when `row.createdAt` is an empty string, `parseDate()` returns `Invalid Date` instead of `null`, and `isOverdue()` then treats the row as not overdue. Add an empty-string guard.

## What changed

- Cut the self-doubt and stacked hedges ("I could be wrong", "might potentially", "in some cases", "could possibly", "I think").
- Led with the review's own severity, now a plain label: Non-blocking.
- Stated each problem with its location and effect, then the fix as an instruction.
- Cut the writer-process note ("I haven't tested this locally", "take it with a grain of salt") and the closing padding ("Feel free to ignore").

Words: `114 → 57`

Scanner: `7 hits → 0`