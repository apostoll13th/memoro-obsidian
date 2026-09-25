# Private upstream verification in CI (T194)

The `check` job runs local vendored hashes, typecheck, lint, tests and build on push/PR.
A local hash match is not an upstream comparison; the verifier labels that distinction.
The `upstream-candidate` job runs on push/manual dispatch after `check`, never on a PR.
It checks out Memoro at PROTOCOL_PIN.memoroBaseCommit, with full history so the separately
pinned enrollment commit is available, then runs:

```sh
node scripts/check-protocol-pin.mjs ../memoro --require-upstream
```

Every comparison uses `git show SHA:path`, not upstream worktree files or a branch name.
Missing checkout, missing commit, differing bytes or hashes fail the job. Candidate
packaging/upload happens only after this verification. No app, public release or push
is performed. Upstream SHAs must already exist in the private remote before CI can fetch
this pair. Native acceptance of that pair remains a separate gate.

## Owner configuration

Create a fine-grained token with access only to `apostoll13th/memoro` and Contents:
read-only; store it as the `MEMORO_READ_TOKEN` Actions repository secret in
`apostoll13th/memoro-obsidian`. Do not paste the token in chat, commit it, or pass it
as a CLI argument. Use the repository Settings → Secrets and variables → Actions UI.
The workflow's ordinary GITHUB_TOKEN has only contents:read on the plugin repository;
all checkouts disable credential persistence. No write/admin permission is needed.
Without the secret, upstream verification explicitly fails instead of silently skipping.

The separate token is necessary because the automatic token is scoped to its current
repository; see [actions/checkout private-repository documentation](https://github.com/actions/checkout/tree/v4#checkout-multiple-repos-private).
Secret availability and configuration are described in [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets).

Pull requests do not receive this token through the workflow, including same-repository
PRs. A successful PR check proves local compatibility only. After review, the trusted
push/manual run is required for an upstream-verified private artifact. Do not change to
pull_request_target or execute contributed code with private credentials to bypass this.

## Local evidence

Fast script tests prove mandatory-checkout refusal, explicit local-only reporting,
immutable byte comparison despite dirty upstream files, and refusal of a changed pinned
commit. The real local Memoro checkout also passed both schema/fixture comparisons.
GitHub workflow execution remains unverified until the commits/pins and secret are
available remotely. No new runtime candidate is natively accepted by these CI changes.
