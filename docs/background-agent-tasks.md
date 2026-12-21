# Background agent tasks

The legacy phone service now exposes three background-task tools:

- `agent_task_create`: create a one-time reminder email or recurring daily news email.
- `agent_task_list`: list tasks stored in the default Google Tasks list.
- `agent_task_cancel`: delete a task by its Google Tasks ID.

Tasks are persisted in Google Tasks, not process memory, so they survive a Render restart and the end of a phone call.

## Required configuration

- Existing Google OAuth credentials used by the service.
- OAuth scopes: `https://www.googleapis.com/auth/tasks` and either `https://www.googleapis.com/auth/gmail.send` or `https://mail.google.com/`.
- `PERSONAL_PIN` and `PERSONAL_PHONES` configured so the personal tools are enabled.
- `AGENT_EMAIL`: default destination address if the caller did not provide one (the tool currently asks for an explicit address).
- Optional `AGENT_NEWS_RSS`, defaulting to Hebrew Google News RSS.
- Optional `AGENT_TASK_POLL_MS`, default 30000 (minimum 15000).

The scheduler is disabled when required scopes are missing. No outbound phone call integration is included yet; reminders are delivered by email. A phone-call provider adapter must be added after the Yemot Mashiach outbound-call API credentials and endpoint contract are confirmed.

Daily news recurrence currently uses a 24-hour interval; daylight-saving/time-zone scheduling should be upgraded to an explicit configured timezone before production use.
