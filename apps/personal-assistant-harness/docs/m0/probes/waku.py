"""Run five reviewed functions with their real DB, outbox and note filter, no pytest or package initializers."""
import ast, subprocess, sys, tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
if not __debug__:
    raise RuntimeError("assertions disabled")
pin="53358d9ada438ca1239024f695b0dadf74fd377b"
def source(p):
    return subprocess.check_output(["git","-C",sys.argv[1],"show",pin+":"+p])
tests=['test_insert_writes_one_pending_row_that_is_due_at_once','test_replay_of_the_same_key_leaves_one_row',
       'test_replay_after_the_row_was_sent_does_not_send_it_again','test_insert_then_due_returns_only_rows_whose_time_has_passed',
       'test_insert_then_a_failure_records_the_error_and_the_next_attempt']
with tempfile.TemporaryDirectory() as tmp:
    for p in ('waku/db.py','waku/alwayson/outbox.py','waku/memory/tool_note.py'):
        f=Path(tmp)/p
        f.parent.mkdir(exist_ok=True,parents=True)
        f.write_bytes(source(p))
    sys.path.insert(0,tmp)
    from waku.db import connect
    from waku.alwayson import outbox
    NOON=datetime(2026,11,16,12,tzinfo=UTC)
    tree=ast.parse(source('evals/deterministic/test_outbox.py'))
    tree.body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in tests+['_add','_rows']]
    exec(compile(tree,'test_outbox.py','exec'))
    print(pin)
    for test in tests:
        with tempfile.TemporaryDirectory(dir=tmp) as home:
            conn=connect(Path(home))
            try:
                globals()[test](conn)
                print('PASS',test)
            finally:
                conn.close()
