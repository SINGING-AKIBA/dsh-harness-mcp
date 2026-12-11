# Repository instructions

Before changing code, read these files in order:

1. docs/task-contract.md
2. docs/architecture.md
3. docs/security.md
4. The relevant open GitHub Issue and current implementation.

## Engineering rules

- Extend DeepSeek Harness through its published Cordis plugin surface and public services. Do not depend on private implementation modules.
- Check the current upstream Harness package/API version before adding or changing an integration.
- Do not copy dsh-superagent-prototype as production code. It is a research reference, not the runtime contract.
- Reuse Harness ConnectionAuthentication and Peer for identity and request admission. Do not create a parallel user, login, or Peer system.
- The OAuth bearer provider must be restricted to this plugin's /mcp resource; never let an MCP token authenticate unrelated Harness routes.
- Keep Harness Session persistence as the only source of truth for conversation history. Persist only MCP task metadata separately.
- Do not create a second Agent, Session, Workspace, shell, or sandbox runtime.
- Do not accept arbitrary host paths, shell commands, permission-mode escalation, or caller-supplied principal IDs.
- Preserve Harness sandbox, approval, preset, and tool authorization behavior.
- Any new MCP tool must define input validation, authorization scope, read-only/destructive annotations, bounded output, and tests.
- Never log passwords, access/refresh tokens, authorization codes, private keys, or environment secrets.
- Do not automatically replay a task after restart if its side effects cannot be proven absent.
- Use ESM, TypeScript strict mode, and small commits tied to GitHub Issues.
- Keep one source of truth for each state. Avoid duplicating session logs, workspace membership, or Agent state.
- Add tests at the lowest layer that can express the behavior, plus real MCP protocol tests for transport changes.
- CI and AI review are engineering checks, not product acceptance. ChatGPT connection and real Harness execution require separate end-to-end validation.

## Workflow

- Work on a feature branch; do not develop directly on main.
- Keep each change small and verifiable.
- Update the task contract when an accepted behavior or boundary changes.
- Run pnpm check before opening or updating a PR.
- Link commits and PRs to the relevant Issues.
- Do not merge a PR unless the user explicitly asks for merging.
