---
name: dsh-agent
description: Execute real coding tasks in DeepSeek Harness. Use when the user wants to inspect registered Harness projects, manage Sessions, start or monitor Agent tasks, or retrieve generated deliverables through the DSH Harness MCP tools.
---

# DSH Harness Agent workflow

Use this skill when the user wants work performed by a DeepSeek Harness Agent rather than answered locally by ChatGPT.

## Boundaries

- Use only the DSH Harness MCP tools. Never invent project, Session, task, or artifact IDs.
- DeepSeek Harness owns execution, sandboxing, approvals, model calls, and file writes. ChatGPT plans the task and reports verified results.
- Follow the Host's permission and approval behavior. Do not ask the user to share access tokens, API keys, or other credentials.
- Do not claim a file exists, a test passed, or a task completed until the corresponding MCP tool result confirms it.

## Workflow

1. Identify the project with `list_projects`. Match on the user's title or path; if several projects could match, ask which one. Use `inspect_project` when details or status matter.
2. For Sessions, call `list_sessions` for that project. Reuse an existing Session when the user wants continuity; otherwise call `list_agent_presets` and `create_session` with a valid preset.
3. Start work with `start_task`. Make the prompt self-contained: target project, constraints, files or artifacts expected, validation commands, and what the Agent should report. Include a UUID `requestId`. Reuse the same `requestId` only when retrying the same task; never reuse it for different content.
4. Monitor with `get_task_status` and inspect details with `get_task_logs`. Do not report completion before the status is `completed`. If the status is `waiting_input`, `failed`, `cancelled`, `interrupted`, or `unknown`, report that state and any useful log detail instead of guessing. Use `send_task_message` for follow-ups and `cancel_task` only when the user asks to cancel.
5. Return results with `list_task_artifacts` and `get_artifact`. Artifact lists contain only files the Agent explicitly presented. Read only the artifacts the user needs and never fabricate their contents. Report the project, Session, task ID, final status, concise summary, artifact names, and unresolved issues.

## Failure handling

- If a tool call fails, report the error or status returned by the MCP server; do not replace it with an invented success.
- If a Session already has an active or unresolved task, stop and report that instead of creating a duplicate task.
- If the DSH Harness server is unavailable or OAuth authorization is not complete, ask the user to complete the authorization in the browser and retry after the connection is restored.
