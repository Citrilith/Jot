# Test a Jot application

`jot test` runs a local Jot 0.6 screen headlessly. It compiles the model for your computer with Cargo, then sends interactions to it using the same protocol as a native host. It runs without Node, Bun, a browser, a phone or a remote service. Use a trusted project and a local Rust toolchain. The first build can download Cargo dependencies. Use `--offline` once they are cached.

```sh
jot init my-counter --example counter
cd my-counter
jot test
```

The counter starter includes [a ten-step test](../tests/scenarios/counter.test.jd). Change `state step = 2` to `state step = 5` and repeat the test. Step 3 can no longer find **Add 2**. If five is intentional, change the test to press **Add 5**, expect **5** after the press and restore, and expect **Double is 10**.

## Test repeated actions

Run `jot init shop --example market` and look at `shop/tests/market.test.jd`. The test selects the **+** button in the second row by key and checks that the first quantity stays put. To reproduce a valid but incorrect edit, change `@adjust($item.id, 1)` to `@adjust(1, 1)`. Both arguments are still integers. `jot check shop` can accept this. `jot test shop` fails at the third step. A selector can identify the correct row while its displayed value is wrong.

The `pairs` starter distinguishes cancelling a selection from clearing the board. Its test makes a match, starts another one and presses **Undo**. The first match should remain. Use `jot review` on two copies to see which control changed and `jot test` to check the actual outcome.

## Write a test

Save each case as a [JotData](../../spec/JOTDATA.md) object in `tests/*.test.jd` beside the entry screen. The only top-level field is `steps`. Files run in filename order, each with a fresh model. One failed step stops its case. Other cases still run.

```jd
>> controls
  > steps
    # [op: expect text: Reset disabled: true]
    # [op: press text: "Add 2"]
    # [op: expect tag: heading text: "2"]
    # [op: press text: Reset]
    # [op: expect tag: heading text: "0"]
```

The runner resolves selectors against each new frame. It never selects a button by action name, screen position or a remembered event handle. Use any combination of `part`, `tag`, `id`, `testid`, `name`, `text` and `key`. The nearest row key can be a number or a string. `key: 2` and `key: "2"` match different rows. Text is the direct rendered content including inline text. It is case sensitive. A selector must match exactly once unless the step checks absence.

| Step | Meaning |
| --- | --- |
| `expect` | Find one node. Optional `disabled` and `value` compare its effective disabled state and rendered value. |
| `absent` | Check that no node matches. |
| `press` | Activate an enabled press target. |
| `edit`, `focus`, `blur` | Interact with a field. Supply a typed `value` for an edit. |
| `submit` | Submit a form through the host validation path. |
| `props` | Supply the complete input object in `value`. |
| `session` | Start or end the model’s local test session with `active: true` or `active: false`. |
| `pending` | Check for a request by `resource` and `effect` (`read` or `write`). Optional `method` and `args` check its contract and payload. |
| `resolve`, `reject` | Complete a pending read by `resource` and optional `method`. Supply the response or typed error in `value`. |
| `confirm`, `decline` | Complete a pending write with the same selectors and `value`. |
| `refresh` | Ask the model to refresh `resource`. |
| `idle` | Check that there are no pending reads or writes. |
| `save`, `restore` | Save a snapshot in memory or restore the last one in this case. |
| `state` | Compare one top-level saved field by `name` and `value`. Session-private screens reject snapshots. Check the rendered field instead. |

A case needs at least one assertion. JD values use their real types. Quote a numeric string. For a nested value, add a child block to the step.

```jd
>> profile
  > steps
    # [op: session active: true]
    # [op: pending resource: account.user effect: read]
    # [op: resolve resource: account.user]
      # value [id: u1 name: Iris]
    # [op: expect tag: heading text: "Hello, Iris"]
```

From the Jot repository root, run the [full profile scenario](../tests/scenarios/profile.test.jd) with a confirmed save, a newer draft, a rejected edit and logout.

```sh
jot test jotkit/tests/resources/edit.jot --case jotkit/tests/scenarios/profile.test.jd
```

## Automation and custom hosts

- `jot test --json` prints a summary of the executed cases. Exit status 0 means every case passed. An assertion, input or build failure exits 1. Usage errors exit 2. Setup failures go to standard error before any case runs. A failed case records the one-based step number. Zero means startup failed.
- `--skeletons` enables automatic loading layouts on the test build. Local builds use `build/test` beside the entry screen. Keep generated files out of source control.
- `jot test --runner ./my-model --case controls.test.jd` skips compilation. This **executes the specified local program** with your permissions. Use only a trusted JotKit JSON-lines model you built. Do not point it at a graphical app. Only the command line can select a runner. No shell command is read from JD.
- Test steps inject service replies locally. They do not connect to APIs. Custom native code runs with the same access as your own programs. Use synthetic data. Reports contain filenames, step numbers and failure reasons. They omit form values, expected values and response bodies.
- A suite allows up to 128 cases, 16 MiB of expanded test data, 256 steps per case, 8 MiB per response and 20 seconds per case after compilation. The JD reader also enforces its usual import and projection limits.

This preview checks compiled screen behavior. Host-specific gestures, layout, accessibility announcements, live networking, arbitrary JotScript unit tests and device builds still need separate coverage.
