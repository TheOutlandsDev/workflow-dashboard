CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL CHECK(length(title) BETWEEN 3 AND 100),
    description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 2000),
    project TEXT NOT NULL CHECK(project IN ('Waypoint','Fieldwork','Relay')),
    assignee TEXT NOT NULL CHECK(assignee IN ('Mira Chen','Theo Lane','Jules Park','Unassigned')),
    priority TEXT NOT NULL CHECK(priority IN ('low','medium','high')),
    status TEXT NOT NULL CHECK(status IN ('backlog','in_progress','review','blocked','done')),
    due_date TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1)
);
CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    from_status TEXT CHECK(from_status IS NULL OR from_status IN ('backlog','in_progress','review','blocked','done')),
    to_status TEXT NOT NULL CHECK(to_status IN ('backlog','in_progress','review','blocked','done')),
    occurred_at TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('created','status_changed')),
    actor TEXT NOT NULL DEFAULT 'Local demo' CHECK(actor = 'Local demo')
);
CREATE INDEX tasks_updated ON tasks(updated_at DESC, id DESC);
CREATE INDEX events_task ON events(task_id, id);
