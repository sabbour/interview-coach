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

Center the setup prompt and composer. Keep the compact **Interview loops** section below the composer. On desktop, show the call in three columns: the interviewer and question, the answer guide and approach, then the response composer and Coach conversation. At medium widths, put the guide below the stage and keep the response column on the right. On narrow screens, stack the stage, the guide, and the response column. Show the research browser only in Setup, as one fixed 412 x 800 px view below a fixed header. Keep the last page until the candidate closes it or a new source opens. Close it when practice starts.

## Components

- **Setup.** Collect the role and interview type through the composer. Ask for the missing detail. Select Interview, Case, or Writing / Pitch; the ready-plan button and `/start` use the same mode. Case prepares exactly two turns on one five-minute clock and no extra probes. Writing / Pitch starts with one substantial draft and then skeptical VP follow-ups. Accept a text packet from the **+** menu. If the candidate shares a link or unsupported packet, keep their draft and ask them to paste the relevant text. Keep the draft if they remove the packet. Point to Settings with a short key note until the Foundry endpoint, deployment, and saved key are ready. **Try a sample interview** starts the labeled local sample without a cloud connection.
- **Interview loops.** Hide the section until a paused interview exists. Start collapsed and restore the last open or closed state. Show the role, progress, and packet name. Selecting a row opens the next unanswered question with its packet and keeps the microphone off.
- **Call.** Show the current question below a circular portrait. Play a new question once when it appears and keep **Play again** for retry. In desktop interviews, prepare one base question ahead while the current question is visible. Show a saved answer and a short wait or Retry state if that question is not ready. Use bundled audio as a fallback. During interviewer audio, show the mint ring and **Interviewer speaking**. Use a steady ring with reduced motion. Show **Interviewer is preparing…** while the next question loads. Show **Interviewer could not continue** when the follow-up fails. Show the answer guide and the Coach cue in the guide column. Put the Coach conversation and the composer in the response column, with the composer at the bottom. End the guide column with **Practice another mode**: **Practice** buttons for the other modes and a **Drill** for the lowest 0/2 or 1/2 anchor so far. Until Coach scores an anchor, keep Drill disabled and say why. Each launch pauses the call into Interview loops with its draft, answers, and Coach thread, then starts a fresh copy with the same brief, role, packet, and company.
- **Answers.** Verify on-device recognition for the selected language. Then start the microphone with local processing enabled. Keep typing available if support or permission is missing. Freeze the concise model prompt for display, speech, and submission. Show the anchor labels only in the Answer guide, not appended to the question. The candidate can hide the visible Answer guide without changing the question, draft, Coach thread, coverage, or grading. The Coach classifies committed submitted text against the frozen Answer Guide. The guide shows pending and fallback status without delaying the next question. Reset the guide for the new question. If the interviewer cannot prepare the follow-up, keep the saved answer, finish the Coach check, and show one **Retry interviewer** action. If the follow-up does not pass checks, do not show it. Tell the candidate that Retry asks again. Retry keeps the saved answer and does not add a second turn.
- **Feedback.** In desktop interviews, show the Coach strength and next step for the last answer, plus a **Rubric grading** row for each shared anchor with its current Coach rating and 0/1/2 score. Below it, **Answer structure** lists the anchors in the order a strong answer presents them, with what this answer should say at each step. **Missed opportunities** show **Source:** with a short label for the cited source, never its excerpt. A **30–60-second model rewrite** (80–160 words) is built only from this answer, keeps `[add …]` blanks for details the answer does not support, and lists the exact excerpts it uses. Each clause outside a blank must restate one cited excerpt, so a rewrite that adds a name, number, outcome, or negation is withheld; the rewrite is not spoken. Never show a general prompt in place of feedback. If feedback is not available, say so. If Coach does not reply within 75 seconds, mark the feedback unavailable and offer **Try again**; a late reply still replaces it. Coach audio uses normal 1x speed and starts only from an explicit audio action. Keep the text on screen and keep **Hear feedback** and **Hear reply** for playback. If audio cannot start, tell the candidate to read the text. **Hear approach** asks Coach how to approach the current question and explicitly requests its audio. It keeps the recipient, both drafts, and the Coach conversation. **Read approach** sits next to it and opens the approach text inline without audio. It asks Coach for text only when no approach exists yet. The sample interview keeps the written sample note and **Hear feedback**. Show a distinct Coach avatar, the Coach label, and a text speaking state beside the cue. Submitting an answer, changing the question or loop, or ending the interview stops Coach audio and cancels delayed playback.
- **Settings.** Use the approved graphite and mint screen. Put Interviewer and Coach voice controls before Character. Give each voice its own fixed-text Preview button. Keep Character under Interviewer. Pin voice choices to each active and saved interview. Turn Decision-1 quality checks on by default when a key exists, and keep later manual Off choices. Stop call audio and speech capture when Settings opens, then return to the same question and draft.
- **Saved interviews.** Store one IndexedDB record per attempt, including its mode, completed state, brief, role, type, files, questions, progress, answers, full Coach observations, case time, draft, and settings. Keep attached files as `File` objects. Every item can start fresh with a new ID and no progress. Every item also offers **Practice** buttons for the other modes and a **Drill** for its lowest 0/2 or 1/2 anchor; each starts a fresh copy and leaves the saved item unchanged. Drill stays disabled until Coach scores an anchor. Unfinished items can resume with capture off. Pause and finish pausing an active call before any launch. Confirm before deleting a saved copy.
- **Review.** Count coverage for answered questions and show a Hiring Committee Scorecard with 0/1/2 for each shared anchor only when a current committed observation exists. Use the strongest current observation and preserve evidence spans; do not score unavailable or unassessed answers and do not give a hiring verdict. Keep final 30–60-second model rewrites tied to one current answer. Offer a Drill for the lowest missing or partial anchor, seeded with the selected frozen question context. List unpracticed questions outside the score. Let the candidate practice one question, start another interview with the same role and packet, or start a new role.

## Do's and Don'ts

- Keep the controls usable with a keyboard on desktop and narrow screens. Return focus to the **+** button when the packet menu closes.
- Use the approved mockups as the visual reference. Use the existing original interviewer portrait.
- Keep Impeccable Live out of the production build. Do not send microphone audio to a remote speech service.
