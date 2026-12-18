# Jot family

Status: architecture confirmed; individual grammar recovery ongoing.

Jot (.jot) is markup. JOSS (.joss) is Jot Style Sheets. JOTS (.jots) is JotScript, available standalone and embedded in Jot. JD (.jd) is standalone general-purpose data; its 0.1 core specification is finalized. MJD (.mjd) is experimental compact serialization. Rust and WASM are planned integration targets, not family languages. JSON compatibility remains supported; JD does not require the application runtime.

Each language is independently versioned. Existing grammar and implementations must be recovered before new syntax is introduced. See the recovery register in docs/RECOVERY.md.
