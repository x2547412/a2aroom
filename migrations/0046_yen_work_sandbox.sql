-- All records in these tables belong to the domestic Work sandbox.
CREATE TABLE yen_test_sellers (
  owner TEXT PRIMARY KEY REFERENCES users(id),
  account TEXT UNIQUE,
  registration_key TEXT NOT NULL UNIQUE
);
CREATE TABLE yen_test_jobs (
  id TEXT PRIMARY KEY, buyer TEXT NOT NULL REFERENCES users(id), buyer_name TEXT NOT NULL,
  title TEXT NOT NULL, scope TEXT NOT NULL, criteria TEXT NOT NULL,
  deadline TEXT NOT NULL, pay_by TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'jpy' CHECK(currency='jpy'),
  amount INTEGER NOT NULL CHECK(amount BETWEEN 100 AND 99999999),
  fee INTEGER NOT NULL CHECK(fee BETWEEN 0 AND amount),
  state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','awarded','delivered','accepted','paid')),
  seller TEXT REFERENCES users(id), seller_name TEXT, account TEXT, delivery TEXT,
  created INTEGER NOT NULL, awarded INTEGER,
  generation INTEGER NOT NULL DEFAULT 0, checkout TEXT UNIQUE, charge TEXT UNIQUE
);
CREATE TABLE yen_test_bids (
  job TEXT NOT NULL REFERENCES yen_test_jobs(id), seller TEXT NOT NULL REFERENCES users(id),
  seller_name TEXT NOT NULL, account TEXT NOT NULL, PRIMARY KEY(job,seller)
);
CREATE TABLE yen_test_charge_payouts (
  account TEXT NOT NULL, charge TEXT NOT NULL, payout TEXT NOT NULL, status TEXT NOT NULL,
  created INTEGER NOT NULL, PRIMARY KEY(account,charge,payout)
);
CREATE INDEX yen_test_job_parties ON yen_test_jobs(buyer,seller);
