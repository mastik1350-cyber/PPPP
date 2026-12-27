# Agent tasks and outbound calls

Background tasks are persisted as tagged notes in the user's Google Tasks default list. They survive the end of a phone call and a Render process restart, provided the Render service is running again and Google OAuth remains valid.

## Supported task types

- `reminder_email`: send a one-time reminder email at the requested time.
- `daily_news_email`: send a recurring Hebrew news email; an optional query filters headlines by matching title words.
- `phone_call`: disabled. Normal outbound calls may be billable, so the agent refuses to create or submit them.
- `phone_tzintuk`: sends only through a dedicated free tzintuk list using Yemot `RunTzintuk` and `phones=tzl:<list_id>`. The recipient answers, hears the personal message, and records a reply. The owner is notified through the owner's free list, hears the saved WAV on return, and can record a voice response; the recipient receives a free-list tzintuk and can hear that response on return. The exchange can continue in both directions. Voice replies are saved to Yemot file storage, not emailed. Set `repeat=daily` for a daily series.

## Yemot tzintuk flow

- Uses `RunTzintuk` only with `phones=tzl:<list_id>`, `sayInfoOnAnswer=true`, and `TzintukTimeOut=16`. There is no direct-number fallback.
- Each recipient must have a separate free tzintuk list containing only that recipient. A shared list would ring every member and could expose a personal message to the wrong person; duplicate list IDs are therefore rejected.
- The owner's list is configured separately. When an owner answers, `/yemot` checks for a saved recipient reply before entering the normal line flow.
- Recorded WAV files are uploaded to the configured main Yemot extension (`EXT`) and played from that extension on the next return call. Google Tasks stores the workflow state and file names so the conversation can survive a Render restart.
- `phone_tzintuk` tasks to the owner phone are treated as self-reminders: the owner presses 1 to hear the reminder, and no reply is sent back to the owner.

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
- Gmail send permission is needed only for email tasks; phone voice replies do not use Gmail
- Yemot credentials: `YEMOT_TOKEN` or `YEMOT_API_USERNAME` + `YEMOT_API_PASSWORD`
- Existing personal-access configuration: `PERSONAL_PIN`, `PERSONAL_PHONES`
- Required for free-list voice tasks: `AGENT_OWNER_PHONE` (owner's Israeli number), `AGENT_TZINTUK_OWNER_LIST_ID` (owner's dedicated list ID), and `AGENT_TZINTUK_LISTS_JSON` (JSON object mapping each other recipient's full local-format phone number to that person's separate list ID; example: `{"0501234567":"123","0527654321":"124"}`). Every list must contain only its intended person.
- Optional: `AGENT_EMAIL` (defaults to `GOOGLE_EMAIL`, for email tasks only), `AGENT_TZINTUK_GOTO`, `AGENT_NEWS_RSS`, `AGENT_TASK_POLL_MS`

## Limitations and production checks

- The scheduler runs inside the Render web service. Render Free may sleep while idle, so exact-time execution is not guaranteed. A reliable always-on scheduler or provider-side scheduling is needed for strict timing.
- Daily tzintuk recurrence preserves the local time in `Asia/Jerusalem`, including daylight-saving changes.
- No live phone call has been performed. Before real use, verify the list IDs and memberships, Google Tasks OAuth scope, Yemot credentials, caller ID, and main-extension routing with one permitted test recipient. The code fails closed if a person's dedicated free-list ID is missing or duplicated.
- Israeli phone numbers must be entered in full local format; short or incomplete numbers are rejected before scheduling.
