# Fixture: plain HTML

A tiny static site with known accessibility violations, listed in `expected.json`
with the file and line that cause each one. The end-to-end test copies this folder
into a temporary git repository, serves it with the built-in static server, and runs
the whole pipeline on it (scan → group → fix → verify → commit → stack → report).

Do not fix the violations here: they are the test data.
