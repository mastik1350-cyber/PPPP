# Agent tasks and outbound calls

Background tasks are persisted as tagged notes in the user's Google Tasks default list. They can survive the end of a phone call and a Render process restart, provided the Render service is running again and Google OAuth remains valid.

## Supported task types

- `reminder_email`: send a one-time reminder email at the requested time.
- `daily_news_email`: send a recurring Hebrew news email; an optional query filters headlines by matching title words.
- `phone_call`: submit a scheduled outbound call through the existing Yemot account. Yemot reads the supplied message using its TTS mode.

These are the currently implemented task types. The system does not yet run arbitrary multi-step agent plans in the background or continue general Gmail, Drive, Calendar, browser, and web workflows after hangup.

## Yemot integration

Uses the documented `RunCampaign` API with `ttsMode=1` and `phones` as a JSON object mapping the Israeli phone number to `{ "text": "..." }`. When `templateId` is omitted, Yemot uses the account's default campaign template. Yemot plays the campaign's general recording first, followed by the personal TTS text. The account therefore needs a valid default campaign template and available units. The call does not replace the incoming IVR/content system.

The returned campaign ID is stored, and `GetCampaignStatus` is polled to record the campaign's completion and recipient counts.

## Safety and reliability

- An outbound call task requires explicit user confirmation for the exact recipient and message.
- Calls are not blindly retried after an ambiguous submission/network error. They are marked `needs_review` to avoid accidental duplicate calls.
- If the service restarts while call submission is in progress, the task is moved to `needs_review` rather than automatically resubmitted.
- Email tasks are retried up to three times on failure.
- Cancellation only deletes a task carrying this agent's metadata marker; unrelated Google Tasks are protected.
- Email destination addresses are validated before sending.
- Google Tasks pagination is followed for up to 500 stored tasks.

## Required configuration

- Google OAuth scope: `https://www.googleapis.com/auth/tasks`
- Email tasks also require `https://www.googleapis.com/auth/gmail.send` or `https://mail.google.com/`
- Yemot credentials: `YEMOT_TOKEN` or `YEMOT_API_USERNAME` + `YEMOT_API_PASSWORD`
- Existing personal-access configuration: `PERSONAL_PIN`, `PERSONAL_PHONES`
- Optional: `AGENT_EMAIL`, `AGENT_NEWS_RSS`, `AGENT_TASK_POLL_MS`

## Limitations and production checks

- Yemot performs the TTS rendering and phone playback. This implementation does not upload a separate Gemini-generated audio file.
- The scheduler runs inside the Render web service. Render Free may sleep while idle, so exact-time execution is not guaranteed. A reliable always-on scheduler or provider-side scheduling is needed for strict timing.
- Daily recurrence currently repeats after a 24-hour interval; it is not yet timezone-aware wall-clock scheduling.
- No production deployment or live phone call has been performed. OAuth scopes, default Yemot campaign template, balance, caller ID, and a permitted test recipient must be verified before live use.
