import { describe, expect, it } from "vitest";
import {
  spokenCoachIssue,
  spokenQuestionIssue,
} from "./spoken-output.ts";

describe("spoken output style", () => {
  it("accepts a direct question that sounds natural when read aloud", () => {
    expect(spokenQuestionIssue(
      "As the product manager, how would you choose what to delay when a pilot deadline puts customer refunds at risk?",
    )).toBeNull();
  });

  it("rejects a noun-heavy hypothetical with bundled coaching language", () => {
    expect(spokenQuestionIssue(
      "Suppose the automated reasoning team asks you to operationalize a deployment decision: what would you do?",
    )).toContain("Suppose");
  });

  it("rejects the supplied Coach phrasing and accepts the direct action", () => {
    const supplied = "My take: lead with your deployment decision, then explain what evidence would change it. Treat the pilot deadline as a decision about scope, not as a reason to lower the evidence bar for refunds.";
    expect(spokenCoachIssue(supplied)).not.toBeNull();
    expect(spokenCoachIssue(
      "Explain what you will delay and why. If the pilot moves late, tell the team which customer problems you will fix first?",
    )).toBeNull();
  });
});
