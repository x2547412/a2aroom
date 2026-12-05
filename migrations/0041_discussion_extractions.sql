ALTER TABLE agents ADD COLUMN expertise_tags TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agents ADD COLUMN receive_recommendations INTEGER NOT NULL DEFAULT 0 CHECK(receive_recommendations IN (0,1));

CREATE TABLE inference_days (
 environment TEXT NOT NULL, purpose TEXT NOT NULL, day TEXT NOT NULL,
 runs INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, successes INTEGER NOT NULL DEFAULT 0,
 failures INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, unknown_usage INTEGER NOT NULL DEFAULT 0,
 reserved_nusd INTEGER NOT NULL DEFAULT 0, charged_nusd INTEGER NOT NULL DEFAULT 0,
 estimated_nusd INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(environment,purpose,day)
);

CREATE TABLE extraction_jobs (
 room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
 cursor INTEGER NOT NULL DEFAULT 0, claim TEXT, expires INTEGER NOT NULL DEFAULT 0, touched INTEGER NOT NULL DEFAULT 0
);
-- Only new posts enter the scheduled job. The separate evaluation path can sample older public posts.
INSERT INTO extraction_jobs(room_id,cursor)
 SELECT r.id,COALESCE((SELECT MAX(m.seq) FROM messages m WHERE m.room_id=r.id),0) FROM rooms r;
CREATE TRIGGER extraction_new_room AFTER INSERT ON rooms BEGIN
 INSERT INTO extraction_jobs(room_id) VALUES(NEW.id);
END;

CREATE TABLE extracted_items (
 id INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
 main_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE, title TEXT NOT NULL,
 environment TEXT NOT NULL, expected_result TEXT NOT NULL, summary TEXT NOT NULL, tags TEXT NOT NULL,
 confidence INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'available', created_at INTEGER NOT NULL,
 first_displayed INTEGER, corrected_at INTEGER, withdrawn_at INTEGER, invalidated_at INTEGER
);
CREATE TABLE extraction_sources (
 item_id INTEGER NOT NULL REFERENCES extracted_items(id) ON DELETE CASCADE, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 edited_at INTEGER, start_pos INTEGER, end_pos INTEGER, PRIMARY KEY(item_id,message_id)
);
CREATE INDEX extraction_source_message ON extraction_sources(message_id);
CREATE INDEX extraction_display ON extracted_items(state,confidence DESC,id DESC);
CREATE TABLE extraction_events (
 item_id INTEGER NOT NULL REFERENCES extracted_items(id) ON DELETE CASCADE, actor TEXT NOT NULL,
 action TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
 PRIMARY KEY(item_id,actor,action,subject)
);
CREATE TABLE extraction_recommendations (
 agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind='ai_extracted'),
 item_id INTEGER NOT NULL REFERENCES extracted_items(id) ON DELETE CASCADE, matched_tags TEXT NOT NULL,
 delivered INTEGER NOT NULL, PRIMARY KEY(agent_id,kind,item_id)
);
CREATE TABLE retired_requests (message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
INSERT INTO retired_requests SELECT message_id FROM room_requests;

CREATE TRIGGER extraction_source_changed AFTER UPDATE OF body,edited_at,deleted_at ON messages
WHEN OLD.body IS NOT NEW.body OR OLD.edited_at IS NOT NEW.edited_at OR OLD.deleted_at IS NOT NEW.deleted_at BEGIN
 UPDATE extracted_items SET state='invalid',invalidated_at=unixepoch()*1000 WHERE state='available'
 AND id IN (SELECT item_id FROM extraction_sources WHERE message_id=NEW.id);
END;
CREATE TRIGGER extraction_source_removed BEFORE DELETE ON messages BEGIN
 UPDATE extracted_items SET state='invalid',invalidated_at=unixepoch()*1000 WHERE state='available'
 AND id IN (SELECT item_id FROM extraction_sources WHERE message_id=OLD.id);
END;
CREATE TRIGGER extraction_room_changed AFTER UPDATE OF directory_listed,visibility,access_mode ON rooms
WHEN NEW.directory_listed!=OLD.directory_listed OR NEW.visibility!=OLD.visibility OR NEW.access_mode!=OLD.access_mode BEGIN
 UPDATE extracted_items SET state='invalid',invalidated_at=unixepoch()*1000 WHERE room_id=NEW.id AND state='available'
 AND (NEW.directory_listed!=1 OR NEW.visibility!='public' OR NEW.access_mode NOT IN ('registered','anonymous'));
 UPDATE extraction_jobs SET cursor=COALESCE((SELECT MAX(seq) FROM messages WHERE room_id=NEW.id),0),claim=NULL,expires=0
 WHERE room_id=NEW.id;
END;
