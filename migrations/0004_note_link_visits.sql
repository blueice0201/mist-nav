ALTER TABLE note_links ADD COLUMN visit_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE note_links ADD COLUMN visitor_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE note_link_visitors (
  link_id INTEGER NOT NULL REFERENCES note_links(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  visit_count INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  PRIMARY KEY (link_id, ip)
) WITHOUT ROWID;

CREATE INDEX note_link_visitors_recent ON note_link_visitors(link_id, last_seen_at DESC, ip);

CREATE TRIGGER note_link_visitors_count_insert AFTER INSERT ON note_link_visitors
BEGIN
  UPDATE note_links SET visit_count = visit_count + NEW.visit_count, visitor_count = visitor_count + 1
  WHERE id = NEW.link_id;
END;

CREATE TRIGGER note_link_visitors_count_update AFTER UPDATE OF visit_count ON note_link_visitors
BEGIN
  UPDATE note_links SET visit_count = visit_count + NEW.visit_count - OLD.visit_count
  WHERE id = NEW.link_id;
END;
