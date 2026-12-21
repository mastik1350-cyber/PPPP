# Agent tasks and outbound calls

Background tasks are stored in the user's Google Tasks default list and survive phone-call disconnects and Render process restarts.

## Supported tasks
- \`reminder_email\`: one-time reminder email.
- \`daily_news_email\`: recurring Hebrew news email.
- \`phone_call\`: scheduled outbound call through the existing Yemot account. The AI-authored message is read aloud using Yemot's TTS mode.

## Yemot integration
Uses the documented \`RunCampaign\` API with \`ttsMode=1\` and \`phones\` as a JSON object mapping the Israeli phone number to \`{ "text": "..." }\`. The API uses the account's default campaign template when \`templateId\` is omitted. Yemot plays the campaign's general recording first, followed by the personal TTS text. The account therefore needs a valid default campaign template and available units. The call does not replace the user's regular incoming IVR/content system.

The returned campaign ID is stored, and \`GetCampaignStatus\` is polled until Yemot reports completion. The task records completed/failed recipient counts.

## Safety and reliability
- An outbound call task requires explicit user confirmation for the exact recipient and message.
- Calls are not blindly retried after an ambiguous submission/network error. They are marked \`needs_review\` to avoid accidentally calling someone twice.
- If the process restarts while a call submission is in progress, the task is moved to \`needs_review\` rather than automatically resubmitted.
- Email tasks are retried up to three times on failure.
- Google Tasks pagination is followed for up to 500 stored tasks.

## Required configuration
- Google OAuth: \`https://www.googleapis.com/auth/tasks\`
- Email task types also require \`https://www.googleapis.com/auth/gmail.send\` or \`https://mail.google.com/\`
- Yemot credentials: \`YEMOT_TOKEN\` or \`YEMOT_API_USERNAME\` + \`YEMOT_API_PASSWORD\`
- Existing personal-access configuration (\`PERSONAL_PIN\`, \`PERSONAL_PHONES\`)
- Optional: \`AGENT_EMAIL\`, \`AGENT_NEWS_RSS\`, \`AGENT_TASK_POLL_MS\`

## Limitations
- Yemot performs the TTS rendering and phone playback. This path does not upload a separate Gemini-generated audio file.
- The scheduler runs inside the Render web service. Render Free may sleep while idle, so exact-time execution is not guaranteed. A reliable always-on scheduler or Yemot-side scheduling is needed for strict timing.
- The daily news recurrence currently repeats after 24 hours; it is not yet a timezone-aware wall-clock schedule.
- No production deployment or live call has been performed. Account-level OAuth, the default Yemot campaign template, balance, caller ID, and a permitted test recipient must be verified before live use.
