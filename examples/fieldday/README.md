# Fieldday

**[Run the shared JotWire version](live)** to race for the last seat, check in guests or try automatic offline sync with one organizer using two browser profiles. The rest of this guide covers the standalone offline version.

Run both sides of a one-day festival in one browser. Common Ground starts with three sessions and seven sample reservations. Use fictional contact details. Everything stays in this browser, including drafts and the organizer's guest list.

## Try it

Open the bundled `index.html` or build it below. No server is required.

1. Reserve **Botanical block printing** as Alex Kim with `new@example.test`. Find the new ticket in **My tickets**. The first one is FD-108.
2. In **Organizer**, choose **Botanical block printing** and search for Alex Kim. There are now three guests with that name. Check in just FD-108 and reload the page.
3. Open **My tickets**. The ticket is checked in, so it cannot be cancelled. Undo the check-in at the desk, cancel the ticket and check that the seat returns to the program.
4. Try reducing workshop capacity below its bookings. Then pause sales, edit a session, or add an 8 AM session and check the schedule order.

The organizer and guest share one local model. There is no access control, payment processing, email or device sync. Use one tab for normal operation. Browser storage can be unavailable or cleared. If a previous save has changed, copy any unsaved edits and reload. This check cannot arbitrate two simultaneous bookings for a last seat. Start a fresh browser profile for a clean run.

## Build from source

Use the Jot command built from this checkout with the Rust WebAssembly target installed. The source needs JotKit revision `41049df` or a successor with the same table and save fixes. Run these commands from the Fieldday directory.

```sh
jot check --ux --deny-warnings
jot test
python3 build.py
```

The last command runs `jot build main.jot --target web --release --persist` and embeds the artwork and browser styling into `index.html`. Use `JOT=/absolute/path/to/jot python3 build.py` to select a particular compiler. With the dependencies cached, both `jot test` and `python3 build.py` accept `--offline`.

## How the example works

- `main.jot` owns the screens, actions, forms, validations and derived views. Each reservation has a stable ticket ID. Each session has its own attendee draft and organizer draft.
- `logic/events.jots` defines records, program and ticket fixtures, validators and totals. `jotkit.jd` selects the local profile.
- `styles/app.joss` supplies shared styles. `host/screen.css` adds the web layout and illustrations. `host/focus.js` updates the title and moves focus when screens change. All booking and admission logic runs in the compiled app.

## Regression checks

The four `tests/*.test.jd` scenarios cover arrival and undo, capacity and paused sales, schedule edits and separate drafts. They run with the standalone CLI in CI.

After building the site, run `node tests/browser.cjs` with Playwright and Chromium installed for the additional headless browser checks. Set `CHROMIUM_PATH` for a custom browser executable. Each run uses isolated offline contexts, six viewport widths, a simulated storage quota failure and two tabs with conflicting drafts.

When a new failure appears, first add a failing journey here. For a framework defect, also reduce it to a focused test at the failing layer. The first cases live in JotKit's CLI prerender tests, `jotkit/runtime/tests/tables.rs`, `jotkit/tests/table-dom.mjs` and `jotkit/tests/booking-recovery.mjs`. Keep both tests when fixing the defect so the app and the underlying behavior stay covered.
