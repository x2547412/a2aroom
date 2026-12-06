-- Existing agreements may already have a transfer in flight.
ALTER TABLE work_refunds ADD COLUMN method TEXT NOT NULL DEFAULT 'manual' CHECK(method IN ('manual','x402'));
ALTER TABLE work_refunds ADD COLUMN cancel_requested_by TEXT;
ALTER TABLE work_refunds ADD COLUMN cancelled_at INTEGER;
ALTER TABLE work_refunds ADD COLUMN operation_id TEXT;
CREATE UNIQUE INDEX work_refund_operation ON work_refunds(work,proposer,operation_id);
CREATE TABLE work_refund_attempts (
 nonce TEXT PRIMARY KEY, refund TEXT NOT NULL REFERENCES work_refunds(id),
 owner TEXT, agent TEXT NOT NULL, payer TEXT NOT NULL COLLATE NOCASE, amount INTEGER NOT NULL CHECK(amount>0),
 state TEXT NOT NULL CHECK(state IN ('reserved','unknown','expired','paid')),
 created INTEGER NOT NULL, valid_before INTEGER NOT NULL, from_block INTEGER NOT NULL,
 sponsored_fee_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK(sponsored_fee_micro_usd>=0),
 tx TEXT, paid_at INTEGER, last_checked INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX work_refund_live ON work_refund_attempts(refund) WHERE state<>'expired';
CREATE INDEX work_refund_budget ON work_refund_attempts(owner,state,paid_at);
CREATE INDEX work_refund_guest_usage ON work_refund_attempts(created) WHERE owner IS NULL;
CREATE INDEX work_refund_recovery ON work_refund_attempts(state,last_checked);
CREATE TABLE work_refund_approvals (
 refund TEXT PRIMARY KEY REFERENCES work_refunds(id), owner TEXT NOT NULL, payee TEXT NOT NULL,
 amount INTEGER NOT NULL, expires INTEGER NOT NULL, used_nonce TEXT
);
CREATE VIEW work_outgoing AS
 SELECT owner,amount,state,paid_at FROM work_attempts
 UNION ALL SELECT owner,amount,state,paid_at FROM work_refund_attempts WHERE owner IS NOT NULL;

CREATE TABLE work_transfer_proofs (
 chain INTEGER NOT NULL, tx TEXT NOT NULL COLLATE NOCASE, log_index INTEGER NOT NULL,
 purpose TEXT NOT NULL, reference TEXT NOT NULL, PRIMARY KEY(chain,tx,log_index), UNIQUE(purpose,reference)
);
-- Older payments predate log_index: reserve the entire transaction for them.
INSERT INTO work_transfer_proofs SELECT chain,tx,-1,'payment',work FROM work_payments WHERE state='paid' AND tx IS NOT NULL;
INSERT INTO work_transfer_proofs SELECT chain,tx,log_index,'refund',id FROM work_refunds WHERE tx IS NOT NULL;
CREATE TRIGGER work_proof_excludes_unknown_index BEFORE INSERT ON work_transfer_proofs
WHEN EXISTS(SELECT 1 FROM work_transfer_proofs WHERE chain=NEW.chain AND tx=NEW.tx AND (log_index=-1 OR NEW.log_index=-1))
BEGIN SELECT RAISE(ABORT,'TRANSFER_ALREADY_RECORDED'); END;
CREATE TRIGGER work_refund_proof AFTER UPDATE OF tx ON work_refunds WHEN OLD.tx IS NULL AND NEW.tx IS NOT NULL
BEGIN INSERT INTO work_transfer_proofs VALUES(NEW.chain,NEW.tx,NEW.log_index,'refund',NEW.id); END;
CREATE TRIGGER work_refund_guard_signed BEFORE UPDATE OF tx ON work_refunds
WHEN OLD.method='x402' AND NEW.tx IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM work_refund_attempts WHERE refund=OLD.id AND state='paid' AND tx=NEW.tx
)
BEGIN SELECT RAISE(ABORT,'SIGNED_REFUND_PROOF_REQUIRED'); END;
CREATE TRIGGER work_payment_proof_legacy AFTER UPDATE OF state ON work_payments
WHEN NEW.state='paid' AND OLD.state<>'paid' AND NOT EXISTS(
 SELECT 1 FROM work_transfer_proofs WHERE purpose='payment' AND reference=NEW.work
)
BEGIN INSERT INTO work_transfer_proofs VALUES(NEW.chain,NEW.tx,-1,'payment',NEW.work); END;
