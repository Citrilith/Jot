# Upgrades and distribution

[Package proposal](README.md) · **Later release design** · No registry, package name or registry URL is reserved.

## Choose a dependency

The author of an iPhone app should be able to answer “will this work here?” before editing a file. Discovery must work without running the downloaded code.

1. `jot search calendar --registry studio --target ios` queries just the selected source. Show the exact scoped name, owner, short description and latest compatible stable release. Keep incompatible and unverified results distinguishable. A private search term must never be forwarded to other sources.
2. `jot info @studio/calendar` shows versioned docs, the shortest usable import, license, public exports, declared targets, known verification results, transitive tools, native code, capabilities and whether the release is withdrawn. Distinguish author claims from independent checks. In a consumer, default to the locked version. An offline query must label the age and origin of cached information.
3. `jot add @studio/calendar --dry-run` evaluates the app's constraints against available trusted metadata. Show the precise changes, unsupported targets and any newly required host code. If the plan needs an uncached catalog, explain how to fetch it explicitly. The preview must remain side-effect free.
4. After adding, `jot why calendar` explains the selection. `jot docs` and the editor use the **same selected version** as the compiler. An author can link a runnable example to a public export. Opening it shows inert source. Running it requires explicit intent and normal build policy.

## Updating without surprises

People need to know three things before upgrading. Which requirement allows a change? What else would move? Does it add a new capability or executable dependency? The design borrows the separation between a requirement and a [resolved Cargo lock](https://doc.rust-lang.org/cargo/guide/cargo-toml-vs-cargo-lock.html), the narrow scope of [cargo update](https://doc.rust-lang.org/cargo/commands/cargo-update.html) and the reverse lookup in [cargo tree](https://doc.rust-lang.org/cargo/commands/cargo-tree.html).

The following is a proposed registry dependency in a future manifest. It must fail validation against the first local-only schema.

```jd
>> jotkit
  edition: "0.6"
  profile: local
  # package [name: planner version: "0.1.0"]
  # dependencies
    # calendar [package: "@studio/calendar" registry: studio version: "^1.4.2"]
```

A developer runs `jot add @studio/calendar`. Select a registry only through an explicit project mapping for that scope, confirm the identity and write a visible source. Use the latest compatible stable version as the lower bound with a caret by default. `--exact` writes an exact version. A change of origin, alias collision or existing conflicting requirement requires an explicit edit. An unqualified spelling can never change a private dependency to a public one. A missing mapping or authentication failure stops the operation without further registry queries.

| Requirement | Allowed versions |
| --- | --- |
| `1.4.2` | Exactly `1.4.2` |
| `~1.4.2` | Stable releases from `1.4.2` up to but excluding `1.5.0` |
| `^1.4.2` | Stable releases from `1.4.2` up to but excluding `2.0.0` |
| `^0.4.2` | Stable releases from `0.4.2` up to but excluding `0.5.0` |
| `^0.0.2` | Exactly `0.0.2` |
| `1.5.0-rc.1` | Only that prerelease, explicitly requested |

Use [SemVer precedence](https://semver.org/spec/v2.0.0.html) for releases. The initial registry grammar accepts full exact versions and the two explicit stable range operators above. No wildcard, floating tag, build metadata, implicit prerelease or ambiguous partial version. `jot outdated` shows the locked, highest compatible and latest stable values separately. A prerelease never slips into a stable build.

### Resolver policy

1. Start from a consistent snapshot of the allowed sources. Bind each name to one canonical origin, including registry identity, and resolve the complete Jot graph. Distinct aliases cannot smuggle in different versions of the same logical package. Native and JS graphs follow their own rules.
2. Intersect all incoming constraints, source edition requirements, toolchain ranges, public contract requirements and target support for each reachable package. Explicitly enabled features are additive. Combine them per package and target. Do not enable features of unreachable dependencies. Use target bindings for mutually exclusive backends.
3. Prefer the current locked assignments whenever they remain valid. For a fresh graph, visit unresolved names in ascending canonical order, try stable candidates in descending SemVer order and backtrack on conflicts. Include an explicitly requested prerelease only as an exact candidate. Reject yanked releases for new assignments. Never let the cache contents or the requesting file order break a tie.
4. For `jot update calendar`, try the highest compatible version of that direct dependency with all unrelated assignments fixed. Allow the selected dependency's old and new transitive dependencies to move only as necessary. Among solutions for that version minimize changes to previously locked nodes, then use the same deterministic candidate order. If an unrelated root would have to move, explain the conflict and require an explicitly wider update. `jot update --all` relaxes that scope while retaining manifest ranges. Neither command edits a requirement.
5. A normal install with a changed manifest minimizes changed locked assignments across the affected graph. `jot update calendar --to 1.4.4` requests an exact resolution within existing requirements. A major upgrade outside the range requires a reviewed manifest change. Reverting the manifest and locks together restores the old plan while the bytes remain available and trusted.
6. A resolution failure leaves all project files intact. Report `package-version-conflict` with the incompatible paths and constraints, including the shortest root-to-requester chain for each. A solver resource limit is a distinct failure. Never report an incomplete search as proof of incompatibility.

One release per Jot name simplifies nominal types, singleton stores, extension ownership and user explanations. The cost is less flexibility for incompatible dependencies. Revisit coexistence after encountering independent real failures with isolated packages. Do not bypass a conflict by resolving the first import differently.

### Worked upgrade

```text
jot update calendar --dry-run

  calendar  1.4.2 → 1.4.4   requested
  dates     2.1.0 → 2.1.3   calendar 1.4.4 requires ^2.1.3
  icons     3.0.0            unchanged
  targets   ios, web
  new scripts or permissions   none
  files     jot.lock
```

If another package requires exactly `dates 2.1.0`, the resolver tries an earlier compatible calendar release. If no newer solution exists, keep the lock intact and explain which constraint blocked the requested upgrade. A dry run reports these changes only when sufficient metadata is already present. Show how to refresh missing metadata explicitly.

For an upgrade that adds executable build code, list the originating package and transitive path. A lock records what was selected. Approval belongs to a separate trust policy and must never be inferred from a downloaded lock.

## Fetch, cache and offline builds

A future lock records the exact registry identity, package name, version, content digest, dependency edges, source edition, applicable host contract, selected features and [target-specific bindings](adapters.md). Git sources, if introduced, must use an explicit allowlisted remote and immutable commit plus content digest. A branch name alone is never sufficient. Keep Git and arbitrary URL dependencies out of the first implementation.

`jot fetch --locked` populates a verified cache for the selected graph without running package code. A later trusted build can fetch missing **locked** bytes automatically. Changing version choices or enabling a newly requested capability requires a separate reviewed operation. Refuse an unlocked offline resolution if the required catalog snapshot or exact files are missing. Report the package, source identity, digest and the command needed to prefetch it. Never substitute an older cached dependency.

Cache immutable bytes by verified digest under a trust domain. Download to temporary storage, validate the expected content and metadata, then publish to the cache under a writer lock. Validate on reuse and quarantine corrupted input. Prevent cross-account discovery of private entries. Prune unreferenced data explicitly. A project must remain reproducible from the committed sources, locks and a complete verified cache or vendor directory after all global state is removed.

`jot vendor` produces a portable source set plus a signed or digest-verified mapping from locked identities to local files. Source replacement must preserve identity and bytes, following the principle behind [Cargo source replacement](https://doc.rust-lang.org/cargo/reference/source-replacement.html). A mirror cannot change package contents under an old checksum. Include required licenses. Report non-redistributable dependencies. A frozen restore must work from that directory with empty caches and disabled network. The application team supplies SDKs and approved compiler toolchains separately.

## Distribution boundary

**Before building a registry**, prove local sharing, two independent authors, a private scope, a reproducible vendor restore and an upgrade conflict. Ship the client and storage protocol independently. A company should be able to host a private source without a public account or fallback to the public service.

| Operation | Observable guarantee |
| --- | --- |
| `jot pack --list` | Preview every included file, size, reason and excluded required file. Show any source dependency that prevents distribution. |
| `jot pack` | Use an allowlist of declared source, exports, reachable private helpers, explicitly included assets, README and licenses. Reject secrets, credentials, development caches, device data, undeclared binaries, links and path escapes. |
| `jot publish --dry-run` | Reopen the candidate archive in an empty project. Validate exports, docs, consumer imports, declared targets and licensing metadata. Report missing SDK verification honestly. Never upload, reserve a name or run unapproved package code. |
| `jot publish` | Require an explicit publishable manifest and authenticated owner authorized for the exact registry and scope. Upload only the reviewed archive with unchanged digest. Publishing is a separate user action. |
| `jot audit` | Identify exposed packages, affected targets, known advisories and compatible fixes with a dated data source. Report stale or unavailable results independently. Never silently update or upload a private dependency graph. |

Keep local packages private by default. To release a path or workspace dependency, the author must explicitly supply a published name, source and compatible requirement in the distribution manifest. Resolve a fresh consumer against published releases before uploading. Do not publish local paths, workspace-only names or an author's lock as a consumer override. Pin build tools and development-only test dependencies separately. Development dependencies never become runtime imports.

Archive entries must be deterministic and use normalized names, ordering, timestamps and modes. Reject duplicate entries, absolute names, links, unbounded extraction, case collisions and traversal before writing any file. Verify from the packed bytes in a fresh directory, in the spirit of [cargo package](https://doc.rust-lang.org/cargo/commands/cargo-package.html). Never follow a symlink into an app's private data. Require explicit inclusion and a review path for unusual assets. Automated secret detection is an extra guard and cannot replace an author reviewing the file list.

## Registry integrity and recovery

A registry should expose immutable, checksummed releases, explicit scopes, versioned signed metadata, monotonically increasing snapshot identities, owner history, key rotation, withdrawal records and provenance. Bootstrap trust separately from the data being downloaded. A digest in an untrusted index cannot authenticate its publisher. Reject conflicting bytes for an existing coordinate, unauthorized source changes, replayed catalog state or unmet signature policy. Fail with `package-integrity` before cache promotion or build.

Use OS credential storage or a scoped provider, following the [Cargo registry authentication model](https://doc.rust-lang.org/cargo/reference/registry-authentication.html). Prefer short-lived CI identity such as [trusted publishing](https://docs.npmjs.com/trusted-publishers/) over permanent write tokens. Scope credentials to the intended registry and operation. Never record credentials in a manifest, URL, lock, diagnostic, published bundle or sub-process log. Avoid logging sensitive paths.

Distinguish an ordinary withdrawal from a confirmed compromise. A **yank** removes a version from new solutions while a verified existing pin may continue with a warning, similar to [Cargo's withdrawal workflow](https://doc.rust-lang.org/cargo/commands/cargo-yank.html). A **revocation** under the project's trust policy blocks even a locked entry. Identify safe replacements and require an explicit update. Offline builds must enforce the last trusted revocation data and disclose its age. If the policy requires fresher data, stop without going online.

Require an independent threat review, demonstrated key recovery, abuse reporting, namespace ownership and retention policies before operating a public registry. This draft defines product behavior. A registry protocol, signing scheme and incident response process need their own review.
