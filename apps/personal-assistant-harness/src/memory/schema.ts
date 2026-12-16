// Slot tags are hex HMACs. This marker inherits through the same short-history links.
export const sharedContext = "shared-context";

export const memoryTables = [
  `CREATE TABLE IF NOT EXISTS claims(
   id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('preference','fact','relationship','experience','goal','style','interest')),
   slot TEXT NOT NULL,value TEXT NOT NULL,origin TEXT NOT NULL CHECK(origin IN ('user','confirmed','feedback')),
   state TEXT NOT NULL CHECK(state IN ('active','retired','disputed','observed','proposed','approved','rolled_back')),
   prior TEXT, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, ended TEXT,
   UNIQUE(scope,id),
   CHECK((kind IN ('style','interest')) = (origin='feedback'))
   ) STRICT`,
  "CREATE INDEX IF NOT EXISTS slots ON claims(scope,slot,state)",
  "CREATE UNIQUE INDEX IF NOT EXISTS current_claim ON claims(scope,slot) WHERE state='active'",
  `CREATE TABLE IF NOT EXISTS evidence(
   scope TEXT NOT NULL, claim TEXT NOT NULL, conversation TEXT, request TEXT NOT NULL,
   quote TEXT NOT NULL, observed TEXT NOT NULL, PRIMARY KEY(scope,claim,request,conversation),
   FOREIGN KEY(scope,claim) REFERENCES claims(scope,id) ON DELETE CASCADE
   )`,
  "CREATE INDEX IF NOT EXISTS source_request ON evidence(scope,conversation,request)",
  "CREATE TABLE IF NOT EXISTS memory_dependencies(scope TEXT NOT NULL,claim TEXT NOT NULL,tag TEXT NOT NULL,PRIMARY KEY(claim,tag),FOREIGN KEY(scope,claim) REFERENCES claims(scope,id) ON DELETE CASCADE) STRICT",
  `CREATE TABLE IF NOT EXISTS revisions(
   id TEXT PRIMARY KEY,scope TEXT NOT NULL,claim TEXT NOT NULL,
   action TEXT NOT NULL CHECK(action IN ('proposed','approved','rolled_back')),
   created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires TEXT,
   FOREIGN KEY(scope,claim) REFERENCES claims(scope,id) ON DELETE CASCADE
   ) STRICT`,
  "CREATE TABLE IF NOT EXISTS dream_jobs(seq INTEGER PRIMARY KEY REFERENCES turns(seq),scope TEXT NOT NULL) STRICT",
  "CREATE TABLE IF NOT EXISTS analysis_jobs(seq INTEGER PRIMARY KEY REFERENCES dream_jobs(seq) ON DELETE CASCADE) STRICT",
  "CREATE TABLE IF NOT EXISTS memory_heads(scope TEXT PRIMARY KEY,epoch INTEGER NOT NULL DEFAULT 0) STRICT",
  "CREATE TABLE IF NOT EXISTS memory_vault(id TEXT PRIMARY KEY, applied INTEGER NOT NULL, head TEXT) STRICT",
  "CREATE TABLE IF NOT EXISTS turn_links(seq INTEGER NOT NULL REFERENCES turns(seq), tag TEXT NOT NULL, PRIMARY KEY(seq,tag)) STRICT",
  "CREATE INDEX IF NOT EXISTS linked_turns ON turn_links(tag,seq)",
  "CREATE TABLE IF NOT EXISTS context_fences(tag TEXT PRIMARY KEY, through_seq INTEGER NOT NULL) STRICT",
  "CREATE INDEX IF NOT EXISTS approved_claims ON claims(scope,id) WHERE state='approved'",
  "CREATE INDEX IF NOT EXISTS approval_expiry ON revisions(claim,expires) WHERE action='approved'",
  "CREATE TABLE IF NOT EXISTS reflection_denials(seq INTEGER PRIMARY KEY REFERENCES turns(seq),scope TEXT NOT NULL,reason TEXT NOT NULL) STRICT",
  "CREATE VIRTUAL TABLE IF NOT EXISTS recall USING fts5(words,concepts,tokenize='unicode61')",
  "CREATE TRIGGER IF NOT EXISTS unindex_claim AFTER DELETE ON claims BEGIN DELETE FROM recall WHERE rowid=old.rowid; END",
  "CREATE TRIGGER IF NOT EXISTS expire_claim AFTER UPDATE OF state ON claims WHEN new.state!='active' BEGIN DELETE FROM recall WHERE rowid=old.rowid; END",
];
