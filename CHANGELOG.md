# Changelog

All notable changes to `@sanchuang-dev/dsh-harness-mcp` are documented here.

## 0.2.0 - 2026-12-28

### Breaking changes

- Require DeepSeek Harness `>=0.4.0-alpha.1 <0.5.0`. DSH 0.2 and 0.3 are no
  longer supported by this release.
- Resolve a Workspace's directory through its default environment
  (`workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`)
  instead of the removed `Workspace.path` field.
- Treat Workspace Registry membership, not a Session's `cwd`, as the authority
  for whether an MCP session belongs to a workspace project. A saved MCP
  session remains usable when its workspace's main directory changes.

### Changed

- Use the colon-qualified `connection:authentication` Cordis service key.
- Update the Cordis, DSH, and Schemastery development/test dependencies for DSH
  0.4.0-alpha.1.
- Document the supported DSH range and pin installation instructions to the
  release tag.

### Tests

- Add a real Workspace Registry integration test covering project discovery,
  session creation, task execution, and resuming an existing task session
  after the workspace main directory changes.
- Update project unit tests for the DSH 0.4 environment model.
- Use a directory junction when an unprivileged Windows account cannot create
  a file symlink during the artifact-boundary test.
