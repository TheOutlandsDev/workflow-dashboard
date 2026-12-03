# OUTLANDS Workflow Dashboard

A local single-user task dashboard with a Python API, SQLite, and a browser UI. The fictional workspace supports task editing, UTC due-date filters, saved views, and reversible archiving.

## Run the six-task replay

Use Python 3.12 and an ordinary Linux user with Chromium's sandbox available. From a fresh copy of this directory, install the pinned test dependencies and provision Chromium for Playwright.

```sh
python3.12 -m venv .venv-browser
.venv-browser/bin/python -m pip install -r requirements-browser.lock
.venv-browser/bin/python -m playwright install chromium
.venv-browser/bin/python -B -m pytest -q -s -W error -p no:cacheprovider tests/browser/test_seeded_planning_replay.py
```

With the dependencies and browser present, the replay uses a new SQLite database, a temporary loopback listener, and an isolated browser context. It freezes the planning date at **December 29, 2026 UTC**. Expect one overdue task, one due today, two in the next seven days, and one undated task. The upcoming view returns two tasks after reload and explicit load, drops to one after archive, and returns to two after restore.

See the [fixture](fixtures/seeded-planning.json) and [methods](METHODS.md) for the exact references and verification steps. The test prints a JSON summary and exits zero on success.

## Try the dashboard manually

From a fresh private copy, run the app using the same environment or install [the development lock](requirements-dev.lock) in a new Python 3.12 environment.

```sh
.venv-browser/bin/python -B run.py
```

Open <http://127.0.0.1:18743/>. The preview uses the server's current UTC date and its own twelve fictional starting tasks. It writes data to `.local/workflow.db` in that copy. Stop the foreground process with Ctrl-C, and use a separate fresh copy for each independent preview. Enter fictional data only.

[Licensing and release status](LICENSING.md)
