"""SQLite persistence and atomic workflow operations, using fictional records."""
from contextlib import closing, contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
import json
import os
import re
import sqlite3
import stat
from typing import Callable
from uuid import uuid4

from .models import ASSIGNEES, PROJECTS, TRANSITIONS


class StoreError(Exception):
    def __init__(self, code, message, status):
        self.code, self.message, self.status = code, message, status


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def utc_today() -> date:
    """Use the server's UTC calendar date for date-only task planning."""
    return datetime.now(timezone.utc).date()


SEEDS = (
    ("Map the sample intake flow", "Sketch a fictional intake path and acceptance notes.", "Waypoint", "Mira Chen", "high", "in_progress", "2026-11-02"),
    ("Check the demo validation rules", "Exercise synthetic field limits and readable feedback.", "Waypoint", "Theo Lane", "high", "review", "2026-11-04"),
    ("Draft a handoff checklist", "Write a short checklist for the fictional release desk.", "Waypoint", "Jules Park", "medium", "backlog", "2026-11-07"),
    ("Label the example milestones", "Use clear names for this made-up project timeline.", "Waypoint", "Unassigned", "low", "done", None),
    ("Build a sample field report", "Create a template with fictional observations only.", "Fieldwork", "Jules Park", "high", "in_progress", "2026-11-03"),
    ("Review the sample map legend", "Await a fictional design decision on legend wording.", "Fieldwork", "Mira Chen", "medium", "blocked", "2026-11-05"),
    ("Prepare a synthetic test set", "Cover empty, boundary and invalid records without real data.", "Fieldwork", "Theo Lane", "medium", "review", "2026-11-06"),
    ("Organize the demo references", "Group the invented examples for a clear walkthrough.", "Fieldwork", "Unassigned", "low", "backlog", None),
    ("Connect the sample status view", "Display the fictional workflow state in a shared view.", "Relay", "Theo Lane", "high", "in_progress", "2026-11-04"),
    ("Confirm the example handoff", "Record acceptance of the fictional handoff exercise.", "Relay", "Jules Park", "medium", "done", "2026-11-01"),
    ("Clarify the demo event labels", "Resolve a made-up wording question before review.", "Relay", "Mira Chen", "medium", "blocked", "2026-11-08"),
    ("Write the walkthrough notes", "Explain what this local synthetic demonstration proves.", "Relay", "Unassigned", "low", "backlog", None),
)


class Store:
    def __init__(self, path, *, planning_clock: Callable[[], date] | None = None):
        self.path = Path(path).absolute()
        self.planning_clock = planning_clock if planning_clock is not None else utc_today

    @contextmanager
    def connect(self):
        # mode=rw prevents a missing database from silently becoming a blank one.
        connection = sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True, timeout=3)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        try:
            yield connection
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def initialize(self):
        if self.path.is_symlink() or (self.path.exists() and not self.path.is_file()):
            raise RuntimeError("Database path must be a regular file")
        if any(parent.is_symlink() for parent in self.path.parents):
            raise RuntimeError("Database parent paths must not be symbolic links")
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.close(fd)
        except FileExistsError:
            # Another initializer may have created the file. The database write
            # lock below serializes schema inspection, seeding and migration.
            if self.path.is_symlink() or not self.path.is_file():
                raise RuntimeError("Database path must be a regular file")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version == 2:
                self._validate_schema(db, 2)
                db.commit()
                return
            if version == 1:
                self._validate_schema(db, 1)
                self._backup_v1(db)
                self._migrate_v2(db)
                self._validate_schema(db, 2)
                db.commit()
                return
            if version != 0 or self._schema_objects(db):
                raise RuntimeError("Unsupported database schema")
            schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
            self._run_script(db, schema)
            base = datetime.now(timezone.utc) - timedelta(hours=12)
            for index, seed in enumerate(SEEDS):
                title, description, project, assignee, priority, status, due = seed
                timestamp = (base + timedelta(minutes=index * 17)).isoformat(timespec="microseconds").replace("+00:00", "Z")
                cursor = db.execute(
                    "INSERT INTO tasks(reference,title,description,project,assignee,priority,status,due_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (f"OW-{1001 + index}", title, description, project, assignee, priority, status, due, timestamp, timestamp),
                )
                db.execute("INSERT INTO events(task_id,to_status,occurred_at,kind) VALUES(?,?,?,'created')", (cursor.lastrowid, status, timestamp))
            db.execute("PRAGMA user_version = 1")
            # A new empty database has no pre-existing data requiring a backup.
            # Both schema versions and the seeds commit as one operation.
            self._migrate_v2(db)
            self._validate_schema(db, 2)
            db.commit()

    @staticmethod
    def _run_script(db, script):
        """Run bundled SQL without executescript's implicit pre-script commit."""
        statement = ""
        for line in script.splitlines(keepends=True):
            statement += line
            if sqlite3.complete_statement(statement):
                db.execute(statement)
                statement = ""
        if statement.strip():
            raise RuntimeError("Incomplete bundled database migration")

    def _migrate_v2(self, db):
        script = (Path(__file__).parent / "migrations" / "002_edit_archive.sql").read_text(encoding="utf-8")
        self._run_script(db, script)
        db.execute("PRAGMA user_version = 2")

    @staticmethod
    def _schema_objects(db):
        def normalize(value):
            return re.sub(r"\s+", " ", value or "").strip()

        return {
            (row["type"], row["name"], row["tbl_name"]): normalize(row["sql"])
            for row in db.execute("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
        }

    def _validate_schema(self, db, version):
        """Refuse unknown objects/constraints rather than infer compatibility."""
        with closing(sqlite3.connect(":memory:")) as expected:
            expected.row_factory = sqlite3.Row
            self._run_script(expected, Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
            if version == 2:
                self._migrate_v2(expected)
            if self._schema_objects(db) != self._schema_objects(expected):
                raise RuntimeError("Unsupported database schema")
        if db.execute("PRAGMA integrity_check").fetchall()[0][0] != "ok" or db.execute("PRAGMA foreign_key_check").fetchone():
            raise RuntimeError("Database integrity verification failed")

    @staticmethod
    def _logical_snapshot(db):
        """Compare backup contents, including history IDs and sequence counters."""
        return (
            db.execute("PRAGMA user_version").fetchone()[0],
            tuple(tuple(row) for row in db.execute("SELECT * FROM tasks ORDER BY id")),
            tuple(tuple(row) for row in db.execute("SELECT * FROM events ORDER BY id")),
            tuple(tuple(row) for row in db.execute("SELECT name,seq FROM sqlite_sequence ORDER BY name")),
        )

    def _backup_v1(self, db):
        """Create and verify a private consistent backup before migration writes.

        The caller holds BEGIN IMMEDIATE but has made no changes. A separate
        read-only source connection avoids backing up a connection with an open
        write transaction, which can hang the SQLite backup operation.
        """
        directory = self.path.parent / "backups"
        if directory.is_symlink():
            raise RuntimeError("Backup path must not be a symbolic link")
        directory.mkdir(mode=0o700, exist_ok=True)
        info = directory.stat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o700 or info.st_uid != os.getuid():
            raise RuntimeError("Backup directory must be owner-private")
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        backup = directory / f"{self.path.stem}-v1-{stamp}-{uuid4().hex}.sqlite3"
        fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.close(fd)
        before = self._logical_snapshot(db)
        try:
            with closing(sqlite3.connect(self.path.as_uri() + "?mode=ro", uri=True, timeout=3)) as source:
                with closing(sqlite3.connect(backup.as_uri() + "?mode=rw", uri=True, timeout=3)) as target:
                    source.backup(target)
                    target.row_factory = sqlite3.Row
                    self._validate_schema(target, 1)
                    if self._logical_snapshot(target) != before:
                        raise RuntimeError("Backup content verification failed")
            fd = os.open(backup, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            fd = os.open(directory, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        except (OSError, sqlite3.Error, RuntimeError) as exc:
            # A failed artifact stays private for owner diagnosis; it must not be
            # treated as a verified backup. The source transaction rolls back.
            raise RuntimeError("Pre-migration backup verification failed") from exc

    @staticmethod
    def task(row):
        result = dict(row)
        result["is_archived"] = result["archived_at"] is not None
        result["allowed_transitions"] = [] if result["is_archived"] else list(TRANSITIONS[result["status"]])
        return result

    @staticmethod
    def events(db, where="", values=(), limit=None):
        query = "SELECT e.*,t.reference AS task_reference,t.title AS task_title FROM events e JOIN tasks t ON t.id=e.task_id " + where
        query += " ORDER BY e.id ASC" if limit is None else " ORDER BY e.id DESC LIMIT ?"
        params = values if limit is None else (*values, limit)
        result = []
        for row in db.execute(query, params):
            item = dict(row)
            item["changes"] = json.loads(item.pop("changes_json"))
            result.append(item)
        return result

    def health(self):
        with self.connect() as db:
            db.execute("SELECT 1").fetchone()

    def list_tasks(self, query="", *, due="all", sort="updated", **filters):
        clauses, values = [], []
        archive = filters.get("archive", "active")
        if archive not in ("active", "archived", "all"):
            raise StoreError("invalid_archive_filter", "Choose active, archived or all tasks.", 422)
        if due not in ("all", "overdue", "today", "next_7_days", "no_due_date"):
            raise StoreError("invalid_due_filter", "Choose a supported due date filter.", 422)
        order_by = {
            "updated": "updated_at DESC,id DESC",
            "due_date": "due_date IS NULL ASC,due_date ASC,updated_at DESC,id DESC",
        }
        if sort not in order_by:
            raise StoreError("invalid_sort", "Choose a supported task sort order.", 422)
        assignee = filters.get("assignee")
        if assignee is not None and assignee not in ASSIGNEES:
            raise StoreError("invalid_assignee_filter", "Choose a supported assignee.", 422)
        # Capture once so filtering and metadata agree even across UTC midnight.
        today = self.planning_clock()
        planning_date = today.isoformat()
        if archive != "all":
            clauses.append("archived_at IS " + ("NOT NULL" if archive == "archived" else "NULL"))
        if due == "overdue":
            clauses.append("due_date < ?")
            values.append(planning_date)
        elif due == "today":
            clauses.append("due_date = ?")
            values.append(planning_date)
        elif due == "next_7_days":
            # Today has its own bucket. Clamp only at date.max to avoid overflow
            # for an injected boundary clock without changing the host clock.
            last_day = date.fromordinal(min(today.toordinal() + 7, date.max.toordinal()))
            clauses.append("due_date > ? AND due_date <= ?")
            values.extend((planning_date, last_day.isoformat()))
        elif due == "no_due_date":
            clauses.append("due_date IS NULL")
        if query:
            # instr has literal substring semantics, including percent/underscore.
            clauses.append("(instr(lower(title),lower(?))>0 OR instr(lower(description),lower(?))>0 OR instr(lower(reference),lower(?))>0)")
            values.extend([query] * 3)
        for key in ("status", "priority", "project", "assignee"):
            if filters.get(key):
                clauses.append(f"{key} = ?")
                values.append(filters[key])
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        with self.connect() as db:
            total = db.execute("SELECT count(*) FROM tasks" + where, values).fetchone()[0]
            items = db.execute("SELECT * FROM tasks" + where + " ORDER BY " + order_by[sort] + " LIMIT 200", values)
            return {"items": [self.task(row) for row in items], "total": total, "planning_date": planning_date}

    def detail(self, task_id):
        with self.connect() as db:
            row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            if row is None:
                raise StoreError("not_found", "Task was not found.", 404)
            return {**self.task(row), "history": self.events(db, "WHERE e.task_id=?", (task_id,))}

    def create(self, payload):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT count(*) FROM tasks").fetchone()[0] >= 200:
                raise StoreError("record_limit", "The fictional demo is limited to 200 tasks.", 409)
            next_id = db.execute("SELECT coalesce(max(id),0)+1 FROM tasks").fetchone()[0]
            timestamp = utc_now()
            cursor = db.execute(
                "INSERT INTO tasks(reference,title,description,project,assignee,priority,status,due_date,created_at,updated_at) VALUES(?,?,?,?,?,?,'backlog',?,?,?)",
                (f"OW-{1000 + next_id}", payload["title"], payload["description"], payload["project"], payload["assignee"], payload["priority"], payload["due_date"], timestamp, timestamp),
            )
            task_id = cursor.lastrowid
            db.execute("INSERT INTO events(task_id,to_status,occurred_at,kind) VALUES(?,?,?,'created')", (task_id, "backlog", timestamp))
            row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            db.commit()
            return self.task(row)

    def change_status(self, task_id, status, version):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._current_task(db, task_id, version)
            self._require_active(row)
            if status not in TRANSITIONS[row["status"]]:
                raise StoreError("invalid_transition", "That status transition is not allowed.", 409)
            timestamp = utc_now()
            db.execute("UPDATE tasks SET status=?,version=version+1,updated_at=? WHERE id=? AND version=?", (status, timestamp, task_id, version))
            db.execute("INSERT INTO events(task_id,from_status,to_status,occurred_at,kind) VALUES(?,?,?,?,'status_changed')", (task_id, row["status"], status, timestamp))
            updated = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            db.commit()
            return self.task(updated)

    @staticmethod
    def _current_task(db, task_id, version):
        row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            raise StoreError("not_found", "Task was not found.", 404)
        if row["version"] != version:
            raise StoreError("conflict", "Task changed. Refresh before trying again.", 409)
        return row

    @staticmethod
    def _require_active(row):
        if row["archived_at"] is not None:
            raise StoreError("task_archived", "Restore this task before making changes.", 409)

    def edit(self, task_id, payload, version):
        fields = ("title", "description", "project", "assignee", "priority", "due_date")
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._current_task(db, task_id, version)
            self._require_active(row)
            changes = {field: {"before": row[field], "after": payload[field]} for field in fields if row[field] != payload[field]}
            if not changes:
                raise StoreError("no_changes", "No task fields changed.", 409)
            timestamp = utc_now()
            db.execute(
                "UPDATE tasks SET title=?,description=?,project=?,assignee=?,priority=?,due_date=?,version=version+1,updated_at=? WHERE id=? AND version=?",
                (*(payload[field] for field in fields), timestamp, task_id, version),
            )
            db.execute(
                "INSERT INTO events(task_id,from_status,to_status,occurred_at,kind,changes_json) VALUES(?,?,?,?,'edited',?)",
                (task_id, row["status"], row["status"], timestamp, json.dumps(changes, ensure_ascii=False, separators=(",", ":"))),
            )
            updated = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            db.commit()
            return self.task(updated)

    def archive(self, task_id, version):
        return self._set_archived(task_id, version, archived=True)

    def restore(self, task_id, version):
        return self._set_archived(task_id, version, archived=False)

    def _set_archived(self, task_id, version, *, archived):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._current_task(db, task_id, version)
            if (row["archived_at"] is not None) == archived:
                code = "already_archived" if archived else "not_archived"
                message = "This task is already archived." if archived else "This task is already active."
                raise StoreError(code, message, 409)
            timestamp = utc_now()
            archived_at = timestamp if archived else None
            db.execute("UPDATE tasks SET archived_at=?,version=version+1,updated_at=? WHERE id=? AND version=?", (archived_at, timestamp, task_id, version))
            db.execute(
                "INSERT INTO events(task_id,from_status,to_status,occurred_at,kind,changes_json) VALUES(?,?,?,?,?,?)",
                (task_id, row["status"], row["status"], timestamp, "archived" if archived else "restored", json.dumps({"archived_at": {"before": row["archived_at"], "after": archived_at}}, separators=(",", ":"))),
            )
            updated = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
            db.commit()
            return self.task(updated)

    def workload(self, *, project=None):
        """Count active unfinished tasks by assignee using one UTC planning day."""
        if project is not None and project not in PROJECTS:
            raise StoreError("invalid_project_filter", "Choose a supported project.", 422)
        planning_date = self.planning_clock().isoformat()
        values = [planning_date]
        where = " WHERE archived_at IS NULL AND status != 'done'"
        if project is not None:
            where += " AND project = ?"
            values.append(project)
        with self.connect() as db:
            rows = db.execute(
                "SELECT assignee,count(*) AS open,"
                "sum(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,"
                "sum(CASE WHEN due_date < ? THEN 1 ELSE 0 END) AS overdue"
                " FROM tasks" + where + " GROUP BY assignee",
                values,
            )
            counts = {row["assignee"]: dict(row) for row in rows}
        return {
            "items": [counts.get(assignee, {"assignee": assignee, "open": 0, "blocked": 0, "overdue": 0}) for assignee in ASSIGNEES],
            "project": project,
            "planning_date": planning_date,
        }

    def overview(self):
        with self.connect() as db:
            db.execute("BEGIN")
            rows = list(db.execute("SELECT project,status,count(*) AS n FROM tasks WHERE archived_at IS NULL GROUP BY project,status"))
            archived_rows = list(db.execute("SELECT project,count(*) AS n FROM tasks WHERE archived_at IS NOT NULL GROUP BY project"))
        total = sum(row["n"] for row in rows)
        count = lambda status: sum(row["n"] for row in rows if row["status"] == status)
        done = count("done")
        projects = []
        for name in ("Waypoint", "Fieldwork", "Relay"):
            subset = [row for row in rows if row["project"] == name]
            size = sum(row["n"] for row in subset)
            finished = sum(row["n"] for row in subset if row["status"] == "done")
            archived = sum(row["n"] for row in archived_rows if row["project"] == name)
            projects.append({"name": name, "total": size, "done": finished, "completion_rate": round(finished / size * 100, 1) if size else 0, "archived": archived})
        return {"total": total, "archived": sum(row["n"] for row in archived_rows), "open": total - done, "in_progress": count("in_progress"), "blocked": count("blocked"), "done": done, "completion_rate": round(done / total * 100, 1) if total else 0, "projects": projects}

    def activity(self, limit):
        with self.connect() as db:
            return {"items": self.events(db, limit=limit)}
