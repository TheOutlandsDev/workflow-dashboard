# Workflow Dashboard replay methods

The [six-task fixture](fixtures/seeded-planning.json) freezes the task identities, due dates, and expected bucket membership. The test uses the application's standard SQLite initializer with the fixture's six rows and an injected planning clock. Both changes are confined to this test process. The real browser, API, and SQL query determine the displayed results.

## Calendar boundaries

| View | Expected references |
| --- | --- |
| Overdue | `OW-1001` |
| Today | `OW-1002` |
| Next 7 days | `OW-1003`, `OW-1004` |
| No due date | `OW-1006` |

On December 29, 2026 UTC, the seven-day window runs from December 30 through January 5, inclusive. `OW-1005` is due January 6 and appears only when the due-date view permits that date. The replay tests the exact references and rendered row counts alongside the API responses.

## Browser preferences and task history

Save **Workshop next seven days** from the active task list. Reload the page and observe the default filters. Select the saved name and use **Load view** to restore the upcoming filter, due-date sort, and list layout. The test compares the browser preference before and after reload and the SQLite bytes before and after the preference operations.

Archive `OW-1004` through the detail dialog, confirm the active upcoming count is one, then open the archived task and restore it. The active upcoming count returns to two. A read-only SQLite check confirms all six tasks remain, `OW-1004` retains its status and due date, and its history is **created → archived → restored**.

The browser test restricts page requests to its owned loopback origin. Dependencies and test browser downloads are separate setup steps. The evidence covers fictional local use in the recorded test environment.

## Provenance

The app, SQLite schema, loopback runner, and static UI come from the owner-directed, AI-assisted Workflow Dashboard demonstration. The test reuses the earlier local browser harness with Chromium's sandbox enabled. The six-task fixture and replay assertions were written for this candidate. Third-party runtime tools and packages retain their own licenses. See the [licensing status](LICENSING.md).
