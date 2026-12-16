import fcntl
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from .config import Chat, Persona
from .provider import Result

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    persona TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;
CREATE TABLE IF NOT EXISTS turns (
    seq INTEGER PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    request_id TEXT NOT NULL,
    user_text TEXT NOT NULL,
    assistant_text TEXT,
    state TEXT NOT NULL CHECK(state IN ('pending','completed','failed','interrupted')),
    error TEXT,
    response_id TEXT,
    actual_model TEXT,
    usage TEXT CHECK(usage IS NULL OR json_valid(usage)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (conversation_id, request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS history ON turns(conversation_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS active_turn ON turns(conversation_id) WHERE state='pending';
PRAGMA user_version = 1;
"""


class ConversationNotFound(Exception):
    pass


class Conflict(Exception):
    pass


class Store:
    def __init__(self, directory: Path):
        self.path = directory / "sessions.sqlite3"

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=3)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db

    @contextmanager
    def running(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        # Recovery can only claim pending requests if no other runtime owns the file.
        with self.path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.connect() as db:
                if db.execute("PRAGMA user_version").fetchone()[0] not in (0, 1):
                    raise RuntimeError("unsupported database version")
                if db.execute("PRAGMA journal_mode=WAL").fetchone()[0] != "wal":
                    raise RuntimeError("WAL unavailable")
                db.execute(
                    "CREATE VIRTUAL TABLE temp.fts_probe USING fts5(body, tokenize='trigram')"
                )
                db.executescript(SCHEMA)
                db.execute(
                    "UPDATE turns SET state='interrupted', error='outcome_unknown' WHERE state='pending'"
                )
            yield

    def create(self, persona: Persona, chat: Chat) -> str:
        cid = str(uuid4())
        with self.connect() as db:
            db.execute(
                "INSERT INTO conversations(id,persona,provider,model,effort) VALUES(?,?,?,?,?)",
                (cid, persona.model_dump_json(), chat.provider, chat.model, chat.effort),
            )
        return cid

    @staticmethod
    def conversation(db, cid: str):
        row = db.execute("SELECT * FROM conversations WHERE id=?", (cid,)).fetchone()
        if row is None:
            raise ConversationNotFound
        return row

    def begin(self, cid: str, key: str, text: str, chat: Chat):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            session = self.conversation(db, cid)
            previous = db.execute(
                "SELECT user_text FROM turns WHERE conversation_id=? AND request_id=?", (cid, key)
            ).fetchone()
            if previous is not None:
                if previous["user_text"] != text:
                    raise Conflict("request_id_reused")
                return None
            if (session["provider"], session["model"], session["effort"]) != (
                chat.provider,
                chat.model,
                chat.effort,
            ):
                raise Conflict("target_changed")
            if db.execute(
                "SELECT 1 FROM turns WHERE conversation_id=? AND state='pending'", (cid,)
            ).fetchone():
                raise Conflict("conversation_busy")
            history = db.execute(
                """SELECT user_text,assistant_text FROM turns
                   WHERE conversation_id=? AND state='completed' ORDER BY seq DESC LIMIT ?""",
                (cid, chat.history_turns),
            ).fetchall()
            db.execute(
                "INSERT INTO turns(conversation_id,request_id,user_text,state) VALUES(?,?,?,'pending')",
                (cid, key, text),
            )
            messages = []
            for row in reversed(history):
                messages.append({"role": "user", "content": row["user_text"]})
                messages.append({"role": "assistant", "content": row["assistant_text"]})
            messages.append({"role": "user", "content": text})
            return Persona.model_validate_json(session["persona"]), messages

    def finish(self, cid: str, key: str, result: Result):
        with self.connect() as db:
            db.execute(
                """UPDATE turns SET state=?,assistant_text=?,error=?,response_id=?,
                   actual_model=?,usage=? WHERE conversation_id=? AND request_id=? AND state='pending'""",
                (
                    "failed" if result.error else "completed",
                    result.text,
                    result.error,
                    result.response_id,
                    result.actual_model,
                    result.usage.model_dump_json() if result.usage else None,
                    cid,
                    key,
                ),
            )

    def read(self, cid: str, key: str | None = None):
        with self.connect() as db:
            session = self.conversation(db, cid)
            rows = db.execute(
                """SELECT seq,request_id,user_text,assistant_text,state,error,actual_model,created_at
                   FROM turns WHERE conversation_id=? AND (? IS NULL OR request_id=?) ORDER BY seq""",
                (cid, key, key),
            )
            turns = [dict(row) for row in rows]
            if key is not None:
                return turns[0]
            persona = Persona.model_validate_json(session["persona"])
            return {"id": cid, "persona_id": persona.id, "name": persona.name, "turns": turns}

    def usage(self):
        with self.connect() as db:
            rows = db.execute("""
                SELECT provider, model AS requested_model, effort, actual_model,
                    count(*) AS turns,
                    count(*) FILTER (WHERE state='completed') AS completed,
                    count(*) FILTER (WHERE state='failed') AS failed,
                    count(*) FILTER (WHERE state='interrupted') AS interrupted,
                    count(*) FILTER (WHERE state='pending') AS pending,
                    count(usage) AS metered,
                    sum(usage ->> '$.input_tokens') AS input_tokens,
                    sum(usage ->> '$.output_tokens') AS output_tokens,
                    sum(usage ->> '$.input_tokens_details.cached_tokens') AS cached_tokens,
                    sum(usage ->> '$.input_tokens_details.cache_write_tokens') AS cache_write_tokens,
                    sum(usage ->> '$.output_tokens_details.reasoning_tokens') AS reasoning_tokens
                FROM turns JOIN conversations ON conversation_id=conversations.id
                GROUP BY provider,model,effort,actual_model
                ORDER BY provider,model,effort,actual_model
            """)
            return [dict(row) for row in rows]
