# Handling public input

## Triage

Start with [new reports](https://github.com/Citrilith/Jot/issues?q=is%3Aissue+is%3Aopen+label%3Atriage), [reports waiting on details](https://github.com/Citrilith/Jot/issues?q=is%3Aissue+is%3Aopen+label%3A%22needs+information%22) and [open pull requests](https://github.com/Citrilith/Jot/pulls). Also check [unlabelled issues](https://github.com/Citrilith/Jot/issues?q=is%3Aissue+is%3Aopen+no%3Alabel) from other clients. Forms set labels. Maintainers make decisions.

1. Check for exposed credentials, private data and vulnerability reports first. Limit exposure and move sensitive follow-up to [private reporting](../SECURITY.md). Never copy the sensitive details into another issue.
2. Check for an existing issue. Link the original before closing a duplicate. Preserve new reproduction details.
3. Confirm the area and label it `bug`, `documentation`, `question` or `enhancement`. Keep `proposal` on design decisions. Try to reproduce bugs with a minimal example on the reported edition. Ask one concrete question if input is missing, apply `needs information` and remove `triage`. Revisit when the reporter replies.
4. Answer questions with a runnable example or a link. Turn gaps in the guide into documentation issues. For accepted work, record the expected behavior and smallest test that demonstrates it. Apply `accepted` and remove `triage` and `needs information`. Use `good first issue` for a contained task with a clear starting file. Use `help wanted` when contributions are welcome.
5. For a proposal, record the problem, alternatives, affected editions, compatibility and migration. A human maintainer records an explicit decision with reasons in the issue. Link experiments to the proposal and keep them separate from the normative spec. Close declined work with a reason and a condition for revisiting it.

## Review and merge

Read the diff, especially new dependencies, build scripts and workflow permissions, before authorizing a fork run. Keep untrusted checks on hosted runners with read-only permissions and no secrets. Never run contributor code in a privileged workflow. Check test evidence and scope, ask for a relevant platform check when needed, and keep the public rationale in the PR. Require a recorded human decision for normative or breaking changes. Check that both accepted and rejected cases have coverage.

The main branch policy requires a PR, a passing **Jot checks** job, current base and resolved conversations. Keep history linear, disallow deletion and force pushes, and squash with a scoped title. Independent approval is a review practice. The rule permits a sole maintainer to merge a reviewed change when no second reviewer is available. Link the PR to the issue and verify closure after merge. Recheck the required status context before renaming jobs.

## Releases

Merging a PR does not authorize publishing. The independent tag conventions are `jot-vX.Y.Z`, `joss-vX.Y.Z`, `jots-vX.Y.Z`, `jd-vX.Y.Z` and `mjd-vX.Y.Z`. No release workflow is enabled here. Confirm the approved language version, fixtures and compatibility notes separately before tagging or distributing a build.
