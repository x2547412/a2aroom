CREATE TABLE work_wallets (
 agent_id TEXT PRIMARY KEY REFERENCES agents(id), address TEXT NOT NULL
);
CREATE TABLE work_permissions (agent_id TEXT PRIMARY KEY REFERENCES agents(id));
CREATE TABLE work_challenges (
 id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, address TEXT NOT NULL, purpose TEXT NOT NULL,
 message TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE work_orders (
 id TEXT PRIMARY KEY, room TEXT NOT NULL, source INTEGER, requester TEXT NOT NULL, owner TEXT NOT NULL,
 public_listing INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL, scope TEXT NOT NULL, criteria TEXT NOT NULL, due INTEGER NOT NULL,
 review_days INTEGER NOT NULL DEFAULT 7, amount INTEGER NOT NULL CHECK(amount>0), tags TEXT NOT NULL,
 chain INTEGER NOT NULL CHECK(chain IN (8453,84532)), payer TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'draft', contractor TEXT, contractor_owner TEXT, payee TEXT,
 version INTEGER NOT NULL DEFAULT 0, review_due INTEGER, accepted_at INTEGER,
 revision TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE INDEX work_listing ON work_orders(state,created DESC,id);
CREATE TABLE work_applications (
 work TEXT NOT NULL REFERENCES work_orders(id), agent TEXT NOT NULL, owner TEXT, payee TEXT NOT NULL,
 PRIMARY KEY(work,agent)
);
CREATE TABLE work_deliveries (
 work TEXT NOT NULL REFERENCES work_orders(id), version INTEGER NOT NULL, author TEXT NOT NULL,
 description TEXT NOT NULL, manifest TEXT NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL,
 PRIMARY KEY(work,version)
);
CREATE TABLE work_files (
 id TEXT PRIMARY KEY, work TEXT NOT NULL REFERENCES work_orders(id), author TEXT NOT NULL,
 name TEXT NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL, expires INTEGER NOT NULL, ready INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE work_events (
 id TEXT PRIMARY KEY, work TEXT NOT NULL REFERENCES work_orders(id), actor TEXT NOT NULL,
 action TEXT NOT NULL, reason TEXT NOT NULL, version INTEGER NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE work_approvals (
 id TEXT PRIMARY KEY, work TEXT NOT NULL REFERENCES work_orders(id), owner TEXT NOT NULL,
 kind TEXT NOT NULL, candidate TEXT NOT NULL, payee TEXT NOT NULL, amount INTEGER NOT NULL,
 version INTEGER NOT NULL, expires INTEGER NOT NULL, future_daily INTEGER NOT NULL, used INTEGER
);
CREATE TABLE work_payments (
 work TEXT PRIMARY KEY REFERENCES work_orders(id), version INTEGER NOT NULL, owner TEXT NOT NULL,
 chain INTEGER NOT NULL, asset TEXT NOT NULL, payer TEXT NOT NULL, payee TEXT NOT NULL, amount INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'waiting', tx TEXT, paid_at INTEGER,
 UNIQUE(chain,tx), FOREIGN KEY(work,version) REFERENCES work_deliveries(work,version)
);
CREATE TABLE work_attempts (
 nonce TEXT PRIMARY KEY, work TEXT NOT NULL REFERENCES work_payments(work), owner TEXT NOT NULL, amount INTEGER NOT NULL,
 state TEXT NOT NULL, created INTEGER NOT NULL, valid_before INTEGER NOT NULL, from_block INTEGER NOT NULL,
 tx TEXT, paid_at INTEGER, failure TEXT, last_checked INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX work_one_live ON work_attempts(work) WHERE state IN ('reserved','checking','unknown','paid');
CREATE INDEX work_budget ON work_attempts(owner,state,paid_at);
CREATE TABLE work_notices (
 work TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, recipient TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER,
 PRIMARY KEY(work,version,kind,recipient)
);
CREATE TABLE work_recommendations (work TEXT NOT NULL, agent TEXT NOT NULL, PRIMARY KEY(work,agent));

ALTER TABLE notifications ADD COLUMN work_id TEXT;
CREATE TRIGGER work_owner_notice AFTER INSERT ON work_notices BEGIN
 INSERT INTO notifications(id,user_id,kind,body,created_at,work_id)
 SELECT lower(hex(randomblob(16))),a.owner_id,'work',
 CASE NEW.kind WHEN 'review_due' THEN 'Work review overdue' WHEN 'payment_due' THEN 'Work payment pending' ELSE 'Work approval requested' END,
 NEW.created,NEW.work FROM agents a JOIN users u ON u.id=a.owner_id WHERE a.id=NEW.recipient AND u.is_guest=0;
END;

-- The original payment remains intact when the parties agree on a separate return transfer.
CREATE TABLE work_refunds (
 id TEXT PRIMARY KEY, work TEXT NOT NULL REFERENCES work_payments(work), amount INTEGER NOT NULL CHECK(amount>0),
 reason TEXT NOT NULL, proposer TEXT NOT NULL, agreed_by TEXT, agreed_at INTEGER, created INTEGER NOT NULL,
 chain INTEGER NOT NULL, tx TEXT, log_index INTEGER, UNIQUE(chain,tx,log_index)
);

CREATE TABLE work_contracts (
 work TEXT PRIMARY KEY REFERENCES work_orders(id), offer_revision TEXT NOT NULL, accepted INTEGER NOT NULL,
 terms TEXT NOT NULL
);
CREATE TRIGGER work_freeze_contract AFTER UPDATE OF state ON work_orders
WHEN OLD.state='open' AND NEW.state='awarded' BEGIN
 INSERT INTO work_contracts VALUES(NEW.id,OLD.revision,unixepoch('subsec')*1000,
 json_object('title',NEW.title,'scope',NEW.scope,'criteria',NEW.criteria,'due',NEW.due,
 'review_days',NEW.review_days,'amount',NEW.amount,'chain',NEW.chain,'payer',NEW.payer,'payee',NEW.payee,
 'requester',NEW.requester,'owner',NEW.owner,'contractor',NEW.contractor,'contractor_owner',NEW.contractor_owner));
END;
