-- V1 rows and event identities survive this transaction. No task is deleted.
ALTER TABLE tasks ADD COLUMN archived_at TEXT;

CREATE TABLE events_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id),
    from_status TEXT CHECK(from_status IS NULL OR from_status IN ('backlog','in_progress','review','blocked','done')),
    to_status TEXT NOT NULL CHECK(to_status IN ('backlog','in_progress','review','blocked','done')),
    occurred_at TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('created','status_changed','edited','archived','restored')),
    actor TEXT NOT NULL DEFAULT 'Local demo' CHECK(actor = 'Local demo'),
    changes_json TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO events_v2(id,task_id,from_status,to_status,occurred_at,kind,actor)
SELECT id,task_id,from_status,to_status,occurred_at,kind,actor FROM events;
-- Preserve AUTOINCREMENT's high-water mark even if an older event was removed.
INSERT INTO sqlite_sequence(name,seq)
SELECT 'events_v2',0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='events_v2');
UPDATE sqlite_sequence
SET seq = max(seq, coalesce((SELECT seq FROM sqlite_sequence WHERE name='events'), 0))
WHERE name='events_v2';
DROP TABLE events;
ALTER TABLE events_v2 RENAME TO events;
CREATE INDEX events_task ON events(task_id, id);
