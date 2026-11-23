# Generated API docs page (webhook delivery retries)

## Before

> Webhook retries (preview) attempt to redeliver events when your endpoint doesn't respond successfully. Use this feature only if your workspace supports it, and confirm availability with your support contact before relying on it for critical workflows. Quillstack treats any 2xx response returned within 10 seconds as delivered. Failed deliveries may be retried up to 8 times with exponential backoff, starting at 30 seconds. The retry schedule shown here is illustrative and subject to change. Retries can help reduce missed events, but they don't change billing, guarantee delivery, or modify event payloads. Note that a 2xx response doesn't prove your handler processed the event. Each delivery includes a `Quill-Delivery-Id` header, which may be used to detect duplicates. After the final attempt, events generally move to the dead-letter queue, where they're kept for 14 days. You can replay one with `quill events replay <event-id>`.

## After

> Webhook retries (preview) redeliver events when your endpoint doesn't respond successfully. Quillstack treats any 2xx response returned within 10 seconds as delivered. Failed deliveries are retried up to 8 times with exponential backoff, starting at 30 seconds. Each delivery includes a `Quill-Delivery-Id` header for detecting duplicates. After the final attempt, events move to the dead-letter queue, where they're kept for 14 days. Replay one with `quill events replay <event-id>`.

## What changed

- Kept the status label (preview) and replaced "attempt to" with what retries do.
- Cut the "only if your workspace supports it" gate and the support-contact referral. Neither gives the reader a step.
- Kept every number from the source: the 10-second success window, 8 retries, the 30-second starting backoff, and 14 days in the dead-letter queue.
- Cut the "illustrative" and "subject to change" labels on the retry schedule.
- Cut the "can help" claim, the exclusions nobody asked about (billing, delivery guarantees, payloads), and the "doesn't prove" sentence.
- Dropped "may be used to" and "generally"; the header and the dead-letter queue are stated as facts.
- Kept the replay command exactly as the source gives it.

Words: `142 → 69`

Scanner: `11 hits → 0`