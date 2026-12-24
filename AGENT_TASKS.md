# Agent tasks and outbound calls

Background tasks are persisted as tagged notes in the user's Google Tasks default list. They survive the end of a phone call and a Render process restart, provided the Render service is running again and Google OAuth remains valid.

## Supported task types

- `reminder_email`: send a one-time reminder email at the requested time.
- `daily_news_email`: send a recurring Hebrew news email; an optional query filters headlines by matching title words.
- `phone_call`: submit a scheduled outbound call through the existing Yemot `RunCampaign` API. Yemot reads the supplied message using its TTS mode.
- `phone_tzintuk`: send an answered personal tzintuk through Yemot `RunTzintuk`. When the recipient answers and presses 1 to enter the line, the system reads the personal message. The recipient can then press 1 to record a reply or 2 to end the call. The WAV recording is emailed to the task's `email`, or by default to `AGENT_EMAIL` / `GOOGLE_EMAIL`. Set `repeat=daily` for a daily series.

## Yemot tzintuk flow

- Uses `RunTzintuk` with a direct phone number, `sayInfoOnAnswer=true`, and `TzintukTimeOut=16`.
- By default, an answered tzintuk is routed to the system's main extension, where the existing `/yemot` handler matches the caller's number to the waiting voice task. Optional `AGENT_TZINTUK_GOTO` overrides the transfer folder; if set, that folder must route into the matching Yemot API extension.
- The message is read from the existing IVR endpoint; no outbound audio file or campaign template is required for this flow.
- The recorded response is retrieved from Yemot and sent as a WAV attachment through Gmail.
- Direct-number calls are billable according to the Yemot API tariff. A free tzintuk-list route is not used by this direct-number implementation.

## Existing campaign-call integration

Uses the documented `RunCampaign` API with `ttsMode=1` and `phones` as a JSON object mapping the Israeli phone number to `{ "text": "..." }`. When `templateId` is omitted, Yemot uses the account's default campaign template. The returned campaign ID is stored, and `GetCampaignStatus` is polled to record completion and recipient counts.

## Safety and reliability

- Every outbound phone task requires explicit user confirmation for the exact recipient, message, and schedule. A recurring series requires explicit approval of the series.
- Calls are not blindly retried after an ambiguous submission/network error. They are marked `needs_review` to avoid accidental duplicate calls.
- If the service restarts while call submission is in progress, the task is moved to `needs_review` rather than automatically resubmitted.
- An unanswered voice task remains available; an interrupted answered call is returned to `waiting_answer` after ten minutes.
- Email tasks are retried up to three times on failure.
- Cancelling a daily tzintuk task cancels its pending and waiting-answer occurrences in the same series.
- Cancellation only deletes tasks carrying this agent's metadata marker; unrelated Google Tasks are protected.
- Email destination addresses are validated before sending.
- Google Tasks pagination is followed for up to 500 stored tasks.

## Required configuration

- Google OAuth credentials: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN`
- Google OAuth scope: `https://www.googleapis.com/auth/tasks`
- Voice reply delivery requires `https://www.googleapis.com/auth/gmail.send` or `https://mail.google.com/`
- Yemot credentials: `YEMOT_TOKEN` or `YEMOT_API_USERNAME` + `YEMOT_API_PASSWORD`
- Existing personal-access configuration: `PERSONAL_PIN`, `PERSONAL_PHONES`
- Optional: `AGENT_EMAIL` (defaults to `GOOGLE_EMAIL`), `AGENT_TZINTUK_GOTO`, `AGENT_NEWS_RSS`, `AGENT_TASK_POLL_MS`

## Limitations and production checks

- The scheduler runs inside the Render web service. Render Free may sleep while idle, so exact-time execution is not guaranteed. A reliable always-on scheduler or provider-side scheduling is needed for strict timing.
- Daily tzintuk recurrence preserves the local time in `Asia/Jerusalem`, including daylight-saving changes.
- No live phone call has been performed. Before real use, verify Google OAuth scopes, Yemot credentials and account balance, caller ID, main-extension routing, and a permitted test recipient.
- Israeli phone numbers must be entered in full local format; short or incomplete numbers are rejected before scheduling.
