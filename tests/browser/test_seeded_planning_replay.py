"""Six fictional tasks exercised through the dashboard and its SQLite-backed API."""

from contextlib import closing
from datetime import date
import json
from pathlib import Path
import sqlite3
from urllib.parse import parse_qs, urlsplit

import pytest

from app import store


pytestmark = pytest.mark.browser
FIXTURE = json.loads(
    (Path(__file__).resolve().parents[2] / "fixtures" / "seeded-planning.json").read_text(
        encoding="utf-8"
    )
)
SAVED_VIEWS_KEY = "outlands.workflow.saved-views.v1"


@pytest.fixture
def planning_day(monkeypatch):
    """Use the usual database initializer with six seeds in this test only."""
    seed_fields = ("title", "description", "project", "assignee", "priority", "status", "due_date")
    seeds = tuple(tuple(task[field] for field in seed_fields) for task in FIXTURE["tasks"])
    monkeypatch.setattr(store, "SEEDS", seeds)
    return date.fromisoformat(FIXTURE["planning_date"])


def response_for(method, path, **parameters):
    def matches(response):
        url = urlsplit(response.url)
        query = parse_qs(url.query, keep_blank_values=True)
        return (
            response.request.method == method
            and url.path == path
            and all(query.get(name) == [value] for name, value in parameters.items())
        )

    return matches


def assert_view(page, expect, response, references, *, ordered=True):
    assert response.status == 200
    payload = response.json()
    assert payload["planning_date"] == FIXTURE["planning_date"]
    assert payload["total"] == len(references)
    observed = [task["reference"] for task in payload["items"]]
    assert (observed if ordered else sorted(observed)) == list(references)
    region = page.locator("#results-region")
    expect(region).to_have_attribute("aria-busy", "false")
    buttons = region.locator("button[data-task-id]")
    expect(buttons).to_have_count(len(references))
    labels = buttons.evaluate_all(
        """buttons => buttons.map(button => button.getAttribute('aria-label').split(':', 1)[0].slice(5))"""
    )
    assert labels == observed
    return {task["reference"]: task for task in payload["items"]}


def task_button(page, task):
    return page.get_by_role("button", name=f"Open {task['reference']}: {task['title']}", exact=True)


def test_seeded_planning_saved_view_and_restore(browser_page, expect, local_server):
    page = browser_page
    references = [task["reference"] for task in FIXTURE["tasks"]]
    initial_database = local_server.database.read_bytes()
    with page.expect_response(response_for("GET", "/api/tasks", due="all", archive="active")) as initial:
        page.goto("/")
    assert_view(page, expect, initial.value, references, ordered=False)
    expect(page.locator("#planning-hint")).to_contain_text(FIXTURE["planning_date"])
    due = page.get_by_role("combobox", name="Due date view", exact=True)
    sort = page.get_by_role("combobox", name="Sort tasks", exact=True)
    totals = {}
    for bucket, expected in FIXTURE["views"].items():
        with page.expect_response(response_for("GET", "/api/tasks", due=bucket, archive="active")) as pending:
            due.select_option(bucket)
        totals[bucket] = len(assert_view(page, expect, pending.value, expected))

    upcoming = FIXTURE["views"]["next_7_days"]
    next_active = response_for("GET", "/api/tasks", due="next_7_days", archive="active", sort="due_date")
    with page.expect_response(next_active) as pending:
        due.select_option("next_7_days")
    assert_view(page, expect, pending.value, upcoming)
    assert page.evaluate("key => localStorage.getItem(key)", SAVED_VIEWS_KEY) is None
    page.locator("#saved-views-summary").click()
    page.get_by_role("textbox", name="View name", exact=True).fill(FIXTURE["view_name"])
    page.get_by_role("button", name="Save current view", exact=True).click()
    expect(page.locator("#saved-view-status")).to_have_text("View saved in this browser.")
    saved_raw = page.evaluate("key => localStorage.getItem(key)", SAVED_VIEWS_KEY)
    saved = json.loads(saved_raw)
    assert set(saved) == {"version", "views"} and saved["version"] == 1 and len(saved["views"]) == 1
    preference = saved["views"][0]
    assert set(preference) == {"id", "name", "settings"}
    assert preference["name"] == FIXTURE["view_name"]
    assert preference["settings"] == {
        "project": "", "assignee": "", "status": "", "priority": "", "archive": "active",
        "due": "next_7_days", "sort": "due_date", "view": "list", "search": "",
    }

    with page.expect_response(response_for("GET", "/api/tasks", due="all", archive="active")) as defaults:
        page.reload()
    assert_view(page, expect, defaults.value, references, ordered=False)
    expect(due).to_have_value("all")
    expect(sort).to_have_value("updated")
    assert page.evaluate("key => localStorage.getItem(key)", SAVED_VIEWS_KEY) == saved_raw
    page.locator("#saved-views-summary").click()
    page.get_by_role("combobox", name="Saved view", exact=True).select_option(preference["id"])
    with page.expect_response(next_active) as reopened:
        page.get_by_role("button", name="Load view", exact=True).click()
    next_tasks = assert_view(page, expect, reopened.value, upcoming)
    expect(due).to_have_value("next_7_days")
    expect(sort).to_have_value("due_date")
    assert local_server.database.read_bytes() == initial_database

    target = next_tasks[FIXTURE["archive_reference"]]
    task_path = f"/api/tasks/{target['id']}"
    archive_filter = page.get_by_role("combobox", name="Filter by archive", exact=True)
    dialog = page.get_by_role("dialog", name=target["title"], exact=True)
    close_dialog = dialog.get_by_role("button", name="Close task details", exact=True)
    remaining = [reference for reference in upcoming if reference != target["reference"]]

    task_button(page, target).click()
    dialog.get_by_role("button", name="Archive task…", exact=True).click()
    with page.expect_response(response_for("POST", task_path + "/archive")) as archive:
        with page.expect_response(next_active) as after_archive:
            dialog.get_by_role("button", name="Confirm archive", exact=True).click()
    assert archive.value.status == 200
    archived_task = archive.value.json()
    assert archived_task["archived_at"] is not None
    assert archived_task["version"] == target["version"] + 1
    assert archived_task["status"] == target["status"]
    assert_view(page, expect, after_archive.value, remaining)
    expect(dialog.get_by_role("button", name="Restore task", exact=True)).to_be_enabled()
    close_dialog.click()

    next_archived = response_for("GET", "/api/tasks", due="next_7_days", archive="archived")
    with page.expect_response(next_archived) as archived_view:
        archive_filter.select_option("archived")
    assert_view(page, expect, archived_view.value, [target["reference"]])
    task_button(page, target).click()
    with page.expect_response(response_for("POST", task_path + "/restore")) as restore:
        with page.expect_response(next_archived) as after_restore:
            dialog.get_by_role("button", name="Restore task", exact=True).click()
    assert restore.value.status == 200
    restored_task = restore.value.json()
    assert restored_task["archived_at"] is None
    assert restored_task["version"] == target["version"] + 2
    for key in ("reference", "title", "status", "due_date"):
        assert restored_task[key] == target[key]
    assert_view(page, expect, after_restore.value, [])
    close_dialog.click()
    with page.expect_response(next_active) as restored_view:
        archive_filter.select_option("active")
    assert_view(page, expect, restored_view.value, upcoming)
    assert page.evaluate("key => localStorage.getItem(key)", SAVED_VIEWS_KEY) == saved_raw

    with closing(sqlite3.connect(local_server.database.as_uri() + "?mode=ro", uri=True)) as db:
        assert db.execute("SELECT COUNT(*) FROM tasks").fetchone() == (len(references),)
        assert db.execute(
            "SELECT archived_at, version, status, due_date FROM tasks WHERE reference=?",
            (target["reference"],),
        ).fetchone() == (None, target["version"] + 2, target["status"], target["due_date"])
        history = [row[0] for row in db.execute(
            "SELECT kind FROM events WHERE task_id=? ORDER BY id", (target["id"],)
        )]
    assert history == ["created", "archived", "restored"]
    print(json.dumps({
        "planning_date": FIXTURE["planning_date"],
        "fixture_tasks": len(references),
        "buckets": totals,
        "saved_view_after_reload": len(next_tasks),
        "next_seven_days": [len(next_tasks), len(remaining), len(upcoming)],
        "archive_reference": target["reference"],
        "saved_view_preserved_database": True,
        "restored_task_version": restored_task["version"],
        "history": history,
    }, sort_keys=True))
