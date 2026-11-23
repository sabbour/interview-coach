---
name: Interview Coach
description: A quiet workspace to practice an interview and review each answer.
colors:
  workspace: "#101817"
  surface: "#15201F"
  field: "#1C2725"
  divider: "#354741"
  text: "#F3F4ED"
  secondary-text: "#B5C5BD"
  accent: "#A4E5CF"
  accent-surface: "#233D34"
  destructive-text: "#F1B5AA"
typography:
  page-title:
    fontFamily: "Source Sans 3, Segoe UI, sans-serif"
    fontSize: "clamp(2.25rem, 5vw, 3rem)"
    fontWeight: 700
    lineHeight: 1.12
    letterSpacing: "-.025em"
  body:
    fontFamily: "Source Sans 3, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  annotation:
    fontFamily: "Caveat, Segoe Print, Bradley Hand, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.1
---

## Overview

The desktop and narrow views use the same graphite and mint palette. One workspace takes candidates from setup to a practice call, then to the interview review.

The local prototype uses sample questions and feedback. Keep an active interview in memory until the candidate saves it. Store saved interview attempts and next-interview preferences in this browser. Persist the open or closed state of **Interview loops** separately.

## Colors

Use graphite for the workspace and the raised surface for the toolbar and side pane. Use mint for the main action, the active speaker, and covered answer points. Use text labels for each state. Give focus an outline that stays visible against both graphite and mint.

## Typography

Use the title scale for the setup prompt and page titles. Use 36 px for the call question, 24 px for section headings, and 18 px for row titles. Use 16 px for body text and controls. Use 14 px for metadata and tabular numerals for progress counts. Use the bundled Caveat Semibold face at 18 px for the setup key annotation and 16 px at the narrow breakpoint.

## Layout

Center the setup prompt and composer. Keep the compact **Interview loops** section below the composer. On desktop, keep the call stage on the left and a narrower answer pane on the right. On narrow screens, stack the stage above the answer pane.

## Components

- **Setup.** Collect the role and interview type through the composer. Ask for the missing detail. Accept a text packet from the **+** menu. If the candidate shares a link or unsupported packet, keep their draft and ask them to paste the relevant text. Keep the draft if they remove the packet. Point to Settings with a short key note until the Foundry endpoint, deployment, and saved key are ready. **Try a sample interview** starts the labeled local sample without a cloud connection.
- **Interview loops.** Hide the section until a paused interview exists. Start collapsed and restore the last open or closed state. Show the role, progress, and packet name. Selecting a row opens the next unanswered question with its packet and keeps the microphone off.
- **Call.** Show the current question below a circular portrait. Play a new question once when it appears and keep **Play again** for retry. In desktop interviews, prepare one base question ahead while the current question is visible. Show a saved answer and a short wait or Retry state if that question is not ready. Use bundled audio as a fallback. During interviewer audio, show the mint ring and **Interviewer speaking**. Use a steady ring with reduced motion. Show the answer guide and **Hear feedback** in the answer pane. Put the composer at the bottom.
- **Answers.** Verify on-device recognition for the selected language. Then start the microphone with local processing enabled. Keep typing available if support or permission is missing. The Coach classifies committed submitted text against the frozen Answer Guide. The guide shows pending and fallback status without delaying the next question. Reset the guide for the new question.
- **Feedback.** Wait for the candidate to choose **Hear feedback**. Keep one pending request per answer. If an answer is active, wait for **Finish answer** or **Send answer**. Show a distinct Coach avatar, the Coach label, and a text speaking state beside the cue. Finish playback before moving to the next question. Cancel pending feedback and stop audio when the candidate ends the interview.
- **Settings.** Use the approved graphite and mint screen. Put Interviewer and Coach voice controls before Character. Give each voice its own fixed-text Preview button. Keep Character under Interviewer. Pin voice choices to each active and saved interview. Make Decision-1 coverage an explicit opt-in. Stop call audio and speech capture when Settings opens, then return to the same question and draft.
- **Saved interviews.** Store one IndexedDB record per attempt, including its brief, role, type, files, questions, progress, answers, draft, and settings. Keep attached files as `File` objects. Resume with capture off. Confirm before deleting a saved copy.
- **Review.** Count coverage for answered questions. Show missed points with a specific tip. List the questions the candidate did not practice outside the score. If the candidate answers no questions, omit the score. Let the candidate practice one question, start another interview with the same role and packet, or start a new role.

## Do's and Don'ts

- Keep the controls usable with a keyboard on desktop and narrow screens. Return focus to the **+** button when the packet menu closes.
- Use the approved mockups as the visual reference. Use the existing original interviewer portrait.
- Keep Impeccable Live out of the production build. Do not send microphone audio to a remote speech service.
