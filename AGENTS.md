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
- Run git diff --check for documentation changes. Once T136 defines the build, run its
  required check/build suites and appropriate two-app acceptance for runtime changes.
- Update docs/HANDOFF.md with completed evidence and remaining scope.
