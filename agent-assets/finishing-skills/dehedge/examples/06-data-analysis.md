# Data analysis summary (onboarding calls vs. customer churn)

## Before

> Based on the dataset you provided (4,812 accounts, Jan–Sep 2026), the data appears to suggest that customers who attended an onboarding call churned less: 6.1% 90-day churn vs. 14.3% for those who didn't. However, it's important to remember that correlation doesn't imply causation, and these results should be interpreted with caution. The sample may not be representative, since onboarding calls were only offered on Pro and Enterprise plans, which already churn less (8.9% overall vs. 15.2% on Basic). Within Pro alone, the gap narrows to 7.4% vs. 10.8%. Note that 312 rows with a missing plan value were excluded. Further analysis would be needed to draw firm conclusions. All figures above were computed directly from the CSV; I did not fabricate any numbers.

## After

> In the dataset you provided (4,812 accounts, Jan–Sep 2026), customers who attended an onboarding call had 6.1% 90-day churn, vs. 14.3% for those who didn't. Onboarding calls were offered only on Pro and Enterprise, which already churn less (8.9% overall vs. 15.2% on Basic). Within Pro alone, the gap narrows to 7.4% vs. 10.8%. The analysis excludes 312 rows with a missing plan value.

## What changed

- Cut "the data appears to suggest" and reported the comparison as measured churn, with no causal claim added.
- Replaced the generic caveats ("correlation doesn't imply causation", "interpreted with caution", "may not be representative") with the specific confound the data shows: onboarding calls were offered only on Pro and Enterprise, which already churn less.
- Kept every number, including the within-Pro comparison that shows how much of the gap remains.
- Kept the 312 excluded rows as a plain fact about the analysis.
- Cut "Further analysis would be needed" and the self-certification ("I did not fabricate any numbers").

Words: `123 → 64`

Scanner: `3 hits → 0`