# Agent tasks and outbound calls

Background tasks are stored in the user's Google Tasks list and continue after the phone call disconnects or the Node process restarts.

## Supported tasks
- `reminder_email`: one-time reminder email.
- `daily_news_email`: recurring Hebrew news email.
- `phone_call`: scheduled outbound call through the existing Yemot account. The message text is read aloud by Yemot's default campaign TTS mode.

## Phone-call API
Uses Yemot `RunCampaign` with `ttsMode=1` and a one-recipient `phones` JSON object. The default campaign template is used; no campaign template ID is required. Yemot's API docs describe this as personal TTS text for explicitly supplied phone numbers.

Required existing configuration:
- `YEMOT_TOKEN` or `YEMOT_API_USERNAME` + `YEMOT_API_PASSWORD`
- Google Tasks and Gmail OAuth scopes for the background scheduler.

Phone calls are initiated only when the agent creates an explicit `phone_call` task. Calls are retried up to three times on errors. The campaign ID is stored with the task when returned.

## Limitations
- Yemot's TTS voice is used to read the AI-authored message; this does not upload a Gemini-generated audio file.
- The current scheduler polls from the Render web service. Render Free can sleep while idle, so exact-time execution is not guaranteed until an always-on scheduler or Yemot-side scheduling is configured.
- End-to-end testing requires the user's Yemot account and a permitted test recipient. No live call has been placed by this code change.
