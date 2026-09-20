# Agent instructions

- Read README.md and docs/HANDOFF.md before work. Follow the linked canonical Memoro
  task and ADR; keep work bounded to the assigned task and its acceptance criteria.
- Repository artifacts are English; replies to the owner are Russian.
- This is a separate Obsidian client repository, not a Codex plugin.
- T132 is documentation/bootstrap only. T133 resolves the proposed transport/identity
  contract before T136 introduces a runtime or a new dependency.
- Use public Obsidian APIs and an explicitly versioned Memoro protocol. Never import
  private Memoro packages, open its SQLite files or mutate scheduler/history directly.
- Never commit vault contents, tokens or private fixtures. Test only in disposable vaults.
- Preserve user changes and follow the existing GitHub repository-local identity.
- Documentation-only: git diff --check and relevant links/config validation; no full suite.
- Code: run relevant fast tests/typecheck/lint/build as affected. Use npm run check
  once for cross-cutting changes or an explicit full-check request. Reuse unchanged evidence.
- Native Obsidian/Electron, two-app probes, screenshots and expensive stress tests
  require an explicit owner signal for that task/suite. Commit/push requests and old
  acceptance checklists do not authorize app launches or automatic heavy reruns.
- Write long output to local logs and report compact results/bounded error excerpts.
  Diagnose failures before requesting another heavy run; do not loop retries.
- Report deferred/not-run checks honestly; pending required evidence prevents claiming
  full milestone acceptance, but does not prevent finishing authorized code/docs.
- Follow Memoro docs/03-development/TESTING.md (T162) for the shared execution policy.
  Plugin CI check/build is fast and stays automatic; it does not launch Obsidian.
- Update docs/HANDOFF.md with completed evidence and remaining scope.
