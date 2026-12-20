# JotScript local preview

A JotKit build reads a trusted Jot entry file and its local modules. The compiler parses the script, checks its types, links markup references and actions, and emits Rust. The Rust compiler builds the same screen for a native host or WebAssembly. A server template cannot run a script. No evaluator or source code is sent to a remote client.

## Write a screen

```jot
>> script [type=jot]:
  state count = 0
  fn twice(n: Int) -> Int { n * 2 }
  derive doubled = twice(count)
  action add(step: Int) { count += step }
<< script

>> document:
  > heading.1: &count <
  > text: Double is &doubled <
  > button.primary [on.press=@add(2)]: Add two <
<< document
```

A `state` cell holds an owned value. `derive` recomputes a read-only value. `fn` performs pure computation. An `action` is an entry point for the view and can update state. Inputs and `let` bindings are immutable. Expressions cannot invoke actions or assign to a cell. The runtime commits a candidate model only after the action and the resulting view both succeed.

Pass changing values to a pure function as arguments. For example, use `fn twice(n: Int) -> Int { n * 2 }` and `derive doubled = twice(count)`. A function or top-level `let` that reads a screen cell, even in a list callback, produces `effect-in-pure-context`. Assigning to a derived value produces `readonly-target`. Discarding a fallible call produces `unhandled-result`.

Code can be separated by line breaks. Use the same [comment forms](EDITION-0.6.md#comments-and-generated-documentation) as Jot markup. Use `%` for a line, `%{ … }%` for a block and `%%` for declaration documentation. Text uses double quotes with JSON escapes. An identifier begins with an ASCII letter or underscore and continues with letters, digits or underscores.

## Modules

A `.jots` file can export named records, immutable constants, pure functions and scoped stores. A declaration is private unless it has `export`. An imported function can call its private helpers, including helpers with the same name in other files. Shared code cannot read the importing screen's state. Pass values explicitly.

```jots
% scores.jots
export type Player = { id: Int, score: Int }
export let limit = 10

export fn total(players: Player[]) -> Int {
  players.reduce((sum, player) => sum + player.score, 0)
}
```

```jot
>> script [type=jot]:
  import { Player, total, limit } from "./scores.jots"
  state team: Player[] = [{ id: 1, score: 3 }]
  derive score = total(team)
<< script

>> document:
  > text: &score out of &limit <
<< document
```

Place imports before declarations. Use relative paths with the extension. Files can import other files. Cycles, duplicate bindings, imports of private symbols and writes to shared constants are errors. The Node host accepts regular files in the same package, rejects symbolic links and checks each import from its defining directory. No registry is queried. A dependency is emitted once per entry build. Nominal record identities survive imports.

A pure imported function or constant can initialize state. A screen method that could observe a partially constructed model cannot. Use `jotlang check file.jots` in a local 0.6 project to check a shared file independently. The library functions `compileLocal` and `checkModule` take a `readScript(specifier, from)` callback returning `{ file, source }` or `undefined`. A custom provider supplies stable file identities and enforces its own path boundary. Diagnostics preserve the failing dependency's file and position. The [basket](../jotkit/examples/basket.jot) uses [bag logic](../jotkit/examples/basket/bag.jots) and [money formatting](../jotkit/examples/basket/money.jots) across two modules.

## Components

See [Jot controls](CONTROLS.md) for the built-in controls and their slots. Use the following mechanism to expose a reusable component of your own.

Import a local `.jot` file by its uppercase name. Give the child typed inputs in a `props` block and declare the events it can send. The following two files are a complete working screen in the local profile.

```jot
% Step.jot
>> props:
  label: String
  amount: Int
<< props

>> script [type=jot]:
  event change(amount: Int)
<< script

>> document:
  > button [on.press=@change(&amount)]: &label <
<< document
```

```jot
% main.jot
>> script [type=jot]:
  import Step from "./Step.jot"
  state count = 0
  action add(by: Int) { count += by }
<< script

>> document:
  > text: &count <
  > Step [label="Add two" amount=2 on.change=@add($event.amount)]: <
  > Step [label="Remove one" amount=-1 on.change=@add($event.amount)]: <
<< document
```

`&label` and `&amount` are read-only in each instance. Omit a nullable input to pass null. A shared input record such as `>> props [from="./controls.jots" type="Adjustment"]` exposes each field of an exported record as an input. Import a record type by name to pass the whole record as one prop.

An event describes what the child reports. The parent owns the action that changes state. The compiler checks the names, argument counts and types of both. Pass a named event parameter or its field directly as an action argument, or capture a value from the parent. A wrapper can forward to its own event. Unhandled events generate no listener. A press becomes a single call to the linked action with values from the displayed revision. No child can reference the parent's state or loop variables by name.

The [quantity row](../jotkit/examples/basket/Quantity.jot) nests two [adjustment buttons](../jotkit/examples/basket/Adjust.jot) and forwards each change to the basket. The row inherits the product's integer `id` as its key. Set a different key at the call site. A component begins a new scope for element IDs, as does a keyed row. Duplicate or blank IDs in a rendered scope invalidate that update.

Use `check Step.jot` to verify a child on its own. Build the screen that supplies its props. When using the compiler as a library, supply `readView(specifier, from)` alongside `readScript` and use `checkOnly: true` for independent checks. A child has one root element and emits events from button presses.

### Local component state (compiled preview)

An imported component can own transient UI state. Use `state` for a menu, `derive` for a value that follows props or state, and a synchronous `action` to make a change. The same component can also declare events for changes the parent owns. Local actions are private. Props are read-only and state initializers must be self-contained.

```jot
>> props:
  title: String
<< props
>> script:
  state expanded = false
  action toggle() { expanded = !expanded }
<< script
>> document:
  > header:
    > heading.1: &title <
    > link [url="/guides"]: All guides <
    > button [aria.expanded=&expanded on.press=@toggle]: More <
    ~> if (&expanded):
      > link [url="/authors"]: Authors <
    <~
  < header
<< document
```

Import the file with `import Header from "./Header.jot"` and use `> Header [title=&title]: <`. Give the page below it a changing key when navigation should replace that page's local state. Updating the title keeps the header's state. Two invocation sites are independent even if they call the same component with identical inputs.

The compiler uses the invocation site and the sequence of typed keys along the path to the instance. A keyed parent carries the identities of its descendants through a reorder. Removing a row from a successful render retires its instance. Reintroducing that key starts fresh. A duplicate key, invalid input or failed action cannot commit a partial frame. Screen snapshots omit local instances. Restoring a snapshot, resetting or remounting the screen starts the instances again.

The [keyed reading list](../jotkit/tests/hydration/shelf.jot) and [shared header](../jotkit/tests/hydration/shell.jot) exercise these rules. Run `node --test jotkit/tests/local-state.mjs` with the built Jot CLI. This preview supports local `let`, `fn` and imported record types. Keep fields, forms, inline record declarations, services and async writes outside these components. Pass store values as props and emit an event to the owner. Generic layout slots and component snapshot policies remain open decisions.

## Host inputs on a screen

A compiled local screen can declare read-only inputs in the same `props` block as a child component. The host supplies the values together. Keep editable drafts in local state. Read inputs in the view, a derived value or an action. State initializers run before the host supplies data, so they must be self-contained.

```jot
>> props:
  round: Int
  winner: String?
<< props
>> script [type=jot]:
  derive status = winner ?? "Open"
  state answer = ""
<< script
>> document:
  > heading.1: Round &round · &status <
  !> field [label="Answer" bind=&answer]
  > button [on.press=@server.post("/answer", &round, &answer)]: Send <
<< document
```

The same root can import a shared input record. See [the board example](../jotkit/tests/resources/board.jot) and its [types](../jotkit/tests/resources/board.jots). Records have named fields. Lists and tuples use arrays. An omitted nullable input is null, even if the previous input set supplied a value. Unknown keys, missing required fields and incompatible values fail the entire update. Handle `Result` and `Unit` before crossing this boundary.

The screen waits for [host data](../jotkit/README.md#provide-screen-inputs). Each new accepted input set preserves compatible keyed controls and local state. To replace the owner, use the session lifecycle. Inputs stay out of snapshots. An action that copies a prop into ordinary state makes that copy part of the state.

A root with props needs a compiled host. The lightweight single-file editor cannot supply its inputs. Imported children still use their parent’s values and can declare events. The same code cannot emit a child event from a standalone root.

## Shared stores

Use a store when two views need the same value. Define the owner in a `.jots` module. Each import in an application points at the same instance for that lifetime.

```jots
% scores.jots
@screen
export store score {
  state points: Int = 0
  derive doubled: Int = points * 2
  action add(n: Int) { points += n }
}
```

```jot
% main.jot
>> script [type=jot]:
  import { score } from "./scores.jots"
<< script

>> document:
  > text: Score &score.points · Double &score.doubled <
  > button [on.press=@score.add(3)]: Add three <
<< document
```

Only the store's actions can write its state. Its derived values are read-only even to the owner. Consumers can read individual fields or call a typed action. The whole store cannot be passed as data. For text editing, bind a local draft to the field, then call the owner's action when the user saves. Pure helpers take values as arguments. A store can use private helpers, types and constants in its defining module. Import stores from views. This preview rejects dependencies between stores and requires a unique store name in one compiled application.

The [Studio example](../jotkit/examples/studio.jot) imports the same [workspace store](../jotkit/examples/studio/data.jots) in a heading, a home panel, a settings panel and the owning screen. The screen's `save` action calls `try workspace.rename(draft)` and `tabs.show(0)`. Calls run synchronously against one candidate model. An accepted save publishes the new heading, panel and tab together in one revision. A failed action leaves the prior committed screen and the editable draft in place. An error handled inside an action can still yield a successful commit.

| Lifetime | When a new instance is created |
| --- | --- |
| `@app` | Opening a new runtime handle or resetting the application |
| `@session` | The host establishes a signed-in session or replaces it with another one |
| `@screen` | Opening a new handle, resetting the application, switching sessions or remounting the root screen |

All scoped stores stay in memory. A public screen snapshot contains the screen's own state. Restoring it on a live handle preserves its stores. A new handle starts with fresh stores even if it restores a saved screen. Changing a conditional panel leaves its owners alive.

### Account changes

Use `@session` for data owned by a signed-in account. For example, a score can survive a new round without carrying over to a different player.

```jots
@session
export store account {
  state points: Int = 0
  action earn() { points += 10 }
}
```

A root that imports a session store, including through a child, waits for a [host session](../jotkit/README.md#account-lifetime). Authentication belongs to the host. It sends a lifecycle event after it authenticates the user. A standalone build with no host signal shows the signed-out placeholder. A second start is an identity change, even for a returning user.

Remounting the root keeps the app and account stores while replacing screen state and drafts. Logout and direct account switching also discard the account stores. An app store survives, so keep private data out of it. A full reset clears all three. Each runtime handle owns its stores independently. A Rust host can share a session-bound resource across several mounted roots.

The preview disables general screen snapshots on account roots. Those snapshots have no account identity, and a screen's ordinary state can contain private text. An application that needs durable private data must use account-specific storage from its host.

## Values

| Type | Behavior |
| --- | --- |
| `Int` | Signed 32-bit. Addition, subtraction, negation and multiplication wrap consistently across build modes. `div` and `rem` return a checked result. |
| `Float` | A binary64 value. Use a decimal point for a floating-point literal. |
| `Bool` | Required for conditions and logical operators. |
| `String` | Unicode text. `length` counts grapheme clusters. Explicit counts are `codePoints`, `byteLength` and `utf16Length`. Methods include `trim`, `contains`, `startsWith`, `endsWith`, `toLowerCase`, `toUpperCase`, `replaceAll` and `split`. |
| `Unit` | The empty value `()`. The default successful result of an action. |
| `T?` | An optional value. Use `null`, `?.` and a lazy `??` fallback. |
| `T[]` or `List<T>` | An ordered collection. Use `get`, `last`, `append`, `take`, `reverse`, `filter`, `map`, `reduce`, `some` and `every`. A list of strings can use `join`. A `map` callback can take a second argument for the zero-based index. |
| `(A, B)` | A typed tuple. Access entries through `.0` and `.1` or destructure a local binding. |
| `Result<T, E>` | A success or a typed failure. `Validation` abbreviates `Result<Unit, String>`. |

Annotations are optional when the initializer determines a type. Empty lists and null need context. Give parameters types. Explicit return types support forward calls and early returns. Define record types before using them. The preview uses named records with owned fields. Copy a record with changes using `{ ...p, active: !p.active }`.

## Working examples

The [team screen](../jotkit/examples/players.jot) sums active scores with ordinary collection functions. The caller can bind a pair of values using `let (count, total) = summary(players)`.

```jots
fn summary(team: Player[]) -> (Int, Int) {
  let active = team.filter(p => p.active)
  let total = active.map(p => p.score).reduce((sum, score) => sum + score, 0)
  (active.length, total)
}
```

The [profile screen](../jotkit/examples/profile.jot) binds an editor to writable state. A normal final value becomes `Ok` at a fallible return site. An explicit `Err` or an existing result passes through. A binding or assignment never wraps success implicitly.

```jots
fn checked(input: String) -> Result<String, String> {
  if input.length < 2 { return Err("Enter at least two characters.") }
  input
}

action save() -> Validation {
  name = try checked(draft)
}
```

`try` propagates a compatible error. `operation() catch fallback` evaluates the fallback on failure. A fallible action reports an application error to the host. The last valid model remains in place, including a draft edited before the failed action.

Use `catch issue { … }` to inspect a typed error. The binding is immutable and only visible inside the fallback. Its last value replaces the missing success. An early `return` exits the enclosing function. The fallback runs only for `Err`.

```jots
type CountError = { code: String }

fn remaining(total: Int, cleared: Int) -> Result<Int, CountError> {
  if cleared > total { return Err({ code: "TooMany" }) }
  total - cleared
}

fn caption(total: Int, cleared: Int) -> String {
  let left = remaining(total, cleared) catch issue { return issue.code }
  if left == 1 { "Last pair" } else { "Keep going" }
}
```

The [runnable example](../jotkit/tests/language/core.jot) also propagates a failure through `try`. Error records work here. General enums and pattern matching are outside this preview.

The [pair game](../jotkit/examples/pairs.jot) demonstrates keyed rows, typed button arguments, record updates and an undo history. Run `npm run preview:jotkit` and open `jotkit/build/preview.html` to try it alongside the source and inspect the document after each interaction. The native and Wasm hosts use the same compiled model. Rendering a row retains the key type. Passing a button handle captures its rendered arguments.

## Form actions

In [registration](../jotkit/examples/registration.jot), a button requests `@form.submit` and the form owns the `on.submit` handler. The compiler can append a typed record after the handler's explicit arguments. A handler that consumes only its explicit arguments can read bound cells directly. This convention applies only to local forms.

```jot
>> script [type=jot]:
  type Entry = { username: String, updates: Bool }
  state greeting = ""

  fn username(value: String) -> Validation {
    if value.contains(" ") { return Err("Use a name without spaces.") }
  }

  action register(entry: Entry) {
    greeting = entry.username
  }
<< script

>> document:
  > form [on.submit=@register]:
    !> field [name="username" label="Name" required minLength=3 validate=username]
    !> field [name="updates" label="Send updates" type=checkbox value=false]
    > button.primary [on.press=@form.submit]: Join <
    > button [on.press=@form.reset]: Reset <
  < form
  > text: &greeting <
<< document
```

`validate=name` is preview syntax for a pure function of the field value. It returns `Result<Unit, E>`. The `Validation` alias uses a string. A structured error crosses the host boundary in `error.detail` for localization. Templates reject custom validators. The host-independent runtime applies the built-in rules before custom ones.

To check against current data, add `validateWith=&otherTitles` next to `validate=validTitle`. The validator accepts the field value followed by a second typed argument, for example `fn validTitle(value: String, titles: String[]) -> Validation`. Supply a named synchronous value from this screen. The model reads it when validation runs. The view carries a validator identifier and the extra input stays in the model. Changing the input alone does not trigger validation. See the [launch board](../jotkit/examples/launch.jot).

Choose optional fields for steps or controls that may be absent. The compiler checks known form names and value types against the handler's record. Dynamic names, conditional presence and constraints are checked in the model. `on.input` and `on.change` handlers can take an additional final argument for the current value. A text change is completed on blur. Selecting a choice or checking a box completes its change immediately. A field callback runs in the same transaction as the edit.

- [Guest list](../jotkit/examples/guests.jot) keeps edits on keyed reorder, submits `guests[]` in display order and distinguishes an active empty list from an absent one.
- [Preferences](../jotkit/examples/preferences.jot) exercises validation timing, regex patterns, typed options, a numeric constraint and live binding. A field with `pattern` enables the optional Rust regex feature at build time.
- The [host protocol](../jotkit/README.md#forms) explains the lifecycle, invalid-submit responses, field errors and focus.

## Read asynchronous data

In a local project, add the following object under the `jotkit.jd` root.

```jd
  # services
    "app/api": "./api.json"
```

In an existing `jotkit.json`, use `"services": { "app/api": "./api.json" }`. The [service contract](../jotkit/tests/resources/api.json) names the module, its service, its lifetime, record types and operations. Each operation specifies its effect, positional parameters and async `Result<Value, Error>`. JSON record types can refer to one another in any order. Cycles are rejected. Only explicitly mapped project files supply contracts. A [host adapter](../jotkit/README.md#run-service-reads) chooses how to perform the work.

```ts
import { api, ApiError, User, Notice } from "app/api"

@session
export store account {
  resource user: Result<User, ApiError> = await api.getCurrentUser()
  derive displayName = user.name
  resource notifications: Result<Notice[], ApiError> = await api.notifications(user.id)
}
```

A `resource` belongs to a store with the same lifetime as the service. Its operation must be a read. The compiler checks the arguments, success type and error type. In markup and derived expressions the resource supplies the successful value. For example, `account.user` has type `User`. Pass that value explicitly to synchronous actions if needed. A state initializer, synchronous function or action cannot suspend.

```jot
>> script [type=jot]:
  import { account } from "./feed.jots"
  import { ApiError } from "app/api"
<< script

>> document:
  ~ boundary:
    > heading.1: Hello, &account.displayName <
    > text: You have &account.notifications.length notifications. <
  ~ loading:
    > text: Loading profile… <
  ~ refreshing:
    > text: Updating profile… <
  ~ catch (error: ApiError):
    > text [aria.live=polite]: $error.message <
    > button [on.press=@resource.retry]: Try again <
  ~<
<< document
```

The body of a `~ boundary` discovers reads as it renders. Inactive conditional branches and skipped operands of `&&`, `||` and `??` produce no demand. Readers of the same declaration with the same arguments share a pending request. A failed or unavailable prerequisite blocks dependent requests. Independent siblings can load together. In the [complete example](../jotkit/tests/resources/feed.jot) a profile name refresh leaves both lists alone when the user ID stays the same.

- A first load shows the loading branch in place of the body. Nest boundaries to let sections appear independently.
- A refresh for the same key keeps the body visible and adds the refreshing branch. Failure retains a usable value and adds the matching catch. A new key discards the old value.
- Missing branches and unmatched errors pass to an enclosing boundary. A fallback reads against its parent. The root supplies generic text for unhandled failures.
- `@resource.retry` in a catch branch retries failed reads of the displayed error type in that boundary. `@retry` is shorthand when no action named `retry` is declared. A successful sibling keeps its value.
- A derived collection callback can read the same resources as its enclosing expression. Empty inputs cause no callback reads. `some` and `every` stop when the result is known. The [collection example](../jotkit/tests/resources/collections.jot) also uses indexed `map`, `filter` and `reduce`.
- A hidden section releases demand. The last reader leaving cancels outstanding work. Ready values stay cached until the key or owner changes. The host may explicitly refresh a visible resource.

## Save a resource

The [profile editor](../jotkit/tests/resources/edit.jot) uses a [store](../jotkit/tests/resources/feed.jots) that owns the profile read and its replacement. The service declares `updateUser` as a write. A successful response supplies the complete user with the same ID and the spelling chosen by the service.

```ts
import { api, ApiError, User, Notice, Activity } from "app/api"

@session
export store account {
  resource user: Result<User, ApiError> = await api.getCurrentUser()
  derive displayName = user.name
  resource notifications: Result<Notice[], ApiError> = await api.notifications(user.id)
  resource activity: Result<Activity[], ApiError> = await api.activity(user.id)

  async action rename(name: String) -> Result<User, ApiError> {
    let updated = try await api.updateUser({ name })
    user.set(updated)
    updated
  }
}
```

Here `try await` propagates a typed rejection before `user.set` runs. The final `updated` becomes `Ok(updated)`. Only the owning store can replace its resource. The success and error types must match the service and the resource. This preview checks one write, one replacement with the unmodified response and one return of that response. Local bindings may prepare arguments. A read-only screen can import the same store. The compiler omits unreachable write methods from its generated Rust.

```ts
state draftName = ""
state saving = false
state saveError: ApiError? = null
derive message = saveError?.message ?? ""
derive welcome = "Hello, " + account.displayName

action clearError() { saveError = null }

async action save() {
  if saving { return }
  let submitted = draftName
  saving = true
  saveError = null
  let updated = await account.rename(submitted.trim()) catch err {
    if draftName == submitted { saveError = err }
    saving = false
    return
  }
  if draftName == submitted { draftName = updated.name }
  saving = false
}
```

Bind the field with `bind=&draftName on.input=@clearError` and set `on.submit=@save` on the form. A button can invoke `@form.submit` and use `disabled=&saving`. The guard also catches a second submit from a keyboard. Validation runs before the write. The two comparisons keep an earlier reply from overwriting a newer draft or marking it invalid.

A screen's `async action` currently handles one awaited store call with `catch` and returns Unit. Its first part stages local changes with the request. The host starts work after that frame commits. The rest runs against the current model, preserving captured `let` bindings. The store update and continuation publish together. A typed rejection belongs to the form. The read boundary still shows the last confirmed profile.

For a control that needs no form feedback, bind a method directly with `on.press=@account.rename(&draftName)`. The [host](../jotkit/README.md#run-service-writes) receives typed rejections through `actionError`. Async actions can start from a press or a valid submit. Input, change and drop handlers remain synchronous.

A lost reply has no value of the service error type. The runtime restores staged cells that still match this submission, reports an uncertain save and revalidates the resource before another write. The runtime never repeats the write automatically. Limit changes before `await` to transient feedback. The host owns authentication and durable deduplication across restarts.

## Scope

This preview builds one screen per root and renders a full candidate view after each successful update. Each declared resource holds a single current argument tuple per root. Separate roots can share a cache through the Rust host. General async actions, automatic sharing between roots, component lifetimes, package imports and routing between compiled models need more work. Performance depends on the workload and host.
