import { describe, expect, it } from "vitest";
import {
  spokenCoachIssue,
  spokenOutputIssue,
  spokenQuestionIssue,
} from "./spoken-output.ts";

describe("spoken output style", () => {
  it.each([
    "Tell me about a project you owned.",
    "Walk me through the migration. What would've changed your mind?",
    "Describe a time the team pushed back. What did you do? What changed?",
    "Suppose traffic doubles overnight. Which part of your design might break first?",
  ])("accepts a natural interviewer prompt: %s", (text) => {
    expect(spokenQuestionIssue(text)).toBeNull();
  });

  it("rejects a noun-heavy hypothetical with bundled coaching language", () => {
    expect(spokenQuestionIssue(
      "Suppose the automated reasoning team asks you to operationalize a deployment decision: what would you do?",
    )).not.toBeNull();
    expect(spokenQuestionIssue("What did you choose? Who pushed back? What changed?")).not.toBeNull();
  });

  it("rejects the supplied Coach phrasing and accepts the direct action", () => {
    const supplied = "My take: lead with your deployment decision, then explain what evidence would change it. Treat the pilot deadline as a decision about scope, not as a reason to lower the evidence bar for refunds.";
    expect(spokenCoachIssue(supplied)).not.toBeNull();
    expect(spokenCoachIssue(
      "Explain what you will delay and why. If the pilot moves late, tell the team which customer problems you will fix first?",
    )).toBeNull();
    expect(spokenCoachIssue(
      "Explain the decision you owned. Give the evidence that shaped the trade-off and changed the scope.",
    )).toBeNull();
  });

  it("keeps the candidate’s choice out of the visible answer guide", () => {
    const claims = [{
      id: "choice", sourceId: "candidate", packetKind: "candidate_experience",
      packetField: "technology_choice", text: "Kata", quote: "I chose Kata over sharing the host kernel.",
    }] as const;
    const text = "Walk me through the runtime project. What decisions did you own?";
    const check = (label: string) => spokenOutputIssue("prepare", {
      questions: [{ text, anchors: [{ label }] }],
    }, undefined, claims);
    expect(check("Why you picked Kata")).toContain("specific choices");
    expect(check("Your personal role and decision")).toBeNull();
  });

  it.each([
    ["metric", "25%", "The pilot improved by 25%."],
    ["decision", "Paused", "I paused the launch."],
  ] as const)("keeps a short candidate %s out of the visible question", (packetField, text, quote) => {
    const issue = spokenOutputIssue("prepare", {
      questions: [{
        text: `What made you choose the ${text} result?`,
        anchors: [{ label: "Decision and outcome" }],
      }],
    }, undefined, [{
      id: packetField,
      sourceId: "candidate",
      packetKind: "candidate_experience",
      packetField,
      text,
      quote,
    }]);
    expect(issue).toContain("specific choices");
  });
});
