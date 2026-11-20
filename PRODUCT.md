# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Interview Coach is for professionals who want to practice for an upcoming interview and get coaching during the practice session.

## Product Purpose

A successful session gives the candidate practice for their upcoming interview and feedback they can use during the session.

## Positioning

Interview Coach combines a mock interview tailored to the candidate's materials with coaching during the same session.

## Operating Context

The candidate starts in chat with whatever describes the role. They can share a job posting link, paste a job description, describe the role in their own words, or add an interview packet.

An interview packet is optional. The candidate can prepare it in advance and add it during the chat. The packet has no fixed format. Examples include plain text, PDF, Markdown, and HTML.

Interview Coach uses the available role information and the expected interview type to play the interviewer.

## Capabilities and Constraints

For each question, Interview Coach shows the points that a strong answer covers. It uses the question and available information about the company’s interview style. As the candidate answers, the guide marks each point they cover.

When the coach has feedback, it gives the candidate a visual or audible cue. The candidate selects the cue to hear the feedback.

Interview Coach uses the GitHub Copilot SDK in bring-your-own-key mode. It uses a Microsoft Foundry API key for model access.

### Data Retention

The local prototype stores explicitly saved interview attempts in this browser until the candidate deletes them. Other retention rules remain open.

## Brand Commitments

The product name is Interview Coach.

## Product Principles

Three principles guide product decisions:

- Use the candidate's materials to tailor the practice to the interview.
- Offer feedback in the moment so the candidate can use it in the same session.
- Let the candidate choose when to hear feedback.
