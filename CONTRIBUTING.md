# Contributing to Jot

A small example that shows where you got stuck is useful. You can submit one without knowing Rust or setting up a development environment. Read the [community guidelines](CODE_OF_CONDUCT.md) before posting.

## Choose a starting point

[Search existing issues](https://github.com/Citrilith/Jot/issues) first. Add new evidence to an existing report or open one of these forms.

| I want to… | Start here |
| --- | --- |
| Show a crash, wrong result or editor problem | [Report a bug](https://github.com/Citrilith/Jot/issues/new?template=bug.yml) |
| Ask how to build something | [Ask a question](https://github.com/Citrilith/Jot/issues/new?template=question.yml) |
| Fix a confusing guide or request an example | [Improve documentation](https://github.com/Citrilith/Jot/issues/new?template=docs.yml) |
| Suggest syntax, a component, a platform feature or a change to behavior | [Propose a change](https://github.com/Citrilith/Jot/issues/new?template=proposal.yml) |
| Disclose a possible vulnerability | [Report it privately](SECURITY.md) |

Use invented data and remove tokens, signing material and private paths. Small fixes can go straight to a PR. For a feature, check the [accepted issues](https://github.com/Citrilith/Jot/labels/accepted) or discuss the problem first. A change to a normative rule or existing behavior needs an explicit decision by a human maintainer before implementation. A draft or a green test run alone cannot change the language.

## Send a pull request

1. Fork [Citrilith/Jot](https://github.com/Citrilith/Jot/fork). Clone your fork and add the upstream repository. Replace `YOUR-LOGIN` in the command below.
2. Create a short-lived branch from current `upstream/main`. Prefer `type/scope/description` such as `fix/parser/duplicate-keys`, `docs/guide/first-app` or `test/joss/token-errors`.
3. Keep the diff focused. Add a passing and a failing case for a parser or spec change. Include the edition, expected diagnostics and any migration impact. Use sample data for screenshots and test fixtures.
4. Run the relevant checks. Commit with a scoped message such as `fix(parser): reject duplicate keys`. Push only your branch to your fork and open a pull request against `Citrilith/Jot:main`. Fill out the template, link the issue and list checks you could not run.
5. Address review comments on the same branch. A maintainer reviews the change and merges after CI passes and conversations are resolved.

```sh
git clone https://github.com/YOUR-LOGIN/Jot.git
cd Jot
git remote add upstream https://github.com/Citrilith/Jot.git
git fetch upstream
git switch -c fix/parser/duplicate-keys upstream/main
```

When your change is committed, use `git push -u origin HEAD`. If you need help before review, open a draft pull request.

## Test locally

For a documentation edit, follow the instructions you changed and check the links. For the compiler, editor and package examples, use Node.js 24 and npm from the root.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run typecheck
npm test --workspace jotlang --workspace jotlang-lsp --workspace jotlang-language --workspace jotlang-server --workspace solid-jotlang
node --test spec/drafts/packages/checks/contract.test.mjs
```

For the runtime, install stable Rust and run the commands below. The [CI workflow](.github/workflows/ci.yml) also shows the exact steps to build the embedded compiler and test the native CLI. Keep tests headless. The CLI tests use temporary loopback servers.

```sh
rustup target add wasm32-unknown-unknown
cargo test --locked --manifest-path jotkit/Cargo.toml --all-features
cargo build --release --locked --target wasm32-unknown-unknown --manifest-path jotkit/play/Cargo.toml
```

Use the [JotKit](jotkit/README.md), [Flutter](flutter/jotl_flutter/README.md) or [Tree-sitter](packages/tree-sitter-jotl/README.md) guides when those areas change. The main checks do not certify every platform. Keep generated binaries, credentials and unrelated formatting out of pull requests.

## What happens after submission

New reports enter [triage](https://github.com/Citrilith/Jot/labels/triage). A maintainer can ask for details, answer, link a duplicate, accept the scope or explain why a change is being deferred or closed. Decisions stay in the issue so other contributors can find them. See [the maintainer checklist](docs/MAINTAINERS.md). Participation does not imply a release date.
