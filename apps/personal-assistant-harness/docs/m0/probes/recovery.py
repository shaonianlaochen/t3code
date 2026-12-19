"""M0 synthetic fault injection only. Neither side has a network client."""
import os, sqlite3, subprocess, sys, tempfile
from pathlib import Path

def db(path):
    conn = sqlite3.connect(path, isolation_level=None)
    conn.execute("pragma journal_mode=WAL")
    conn.execute("pragma synchronous=FULL")
    return conn

def check(actual, expected, label):
    if actual != expected:
        raise AssertionError((label, actual, expected))
    print("PASS", label, actual)

def attempt(root, phase):
    h, t = db(root/'local'), db(root/'remote')
    h.execute("begin immediate")
    h.execute("insert or ignore into jobs values('k1','session1','pending')")
    if phase == 'before_commit':
        os._exit(17)
    h.commit()
    if phase == 'offline':
        os._exit(17)
    key, ns = h.execute("select k,ns from jobs where state='pending'").fetchone()
    if phase == 'reauth' and ns != 'session2':
        h.execute("update jobs set state='reconcile'")
        return
    t.execute("insert or ignore into launches values(?,?)", (ns,key))
    if phase == 'ack_lost':
        os._exit(17)
    h.execute("update jobs set state='accepted' where k=?", (key,))

def run(root):
    h, t = db(root/'local'), db(root/'remote')
    h.executescript("""create table jobs(k primary key,ns,state);
        create table inbox(e primary key,pos);
        create table cursor(pos); insert into cursor values(0);""")
    t.execute("create table launches(ns,k,unique(ns,k))")
    def crash(phase):
        r = subprocess.run([sys.executable,__file__,str(root),phase])
        check(r.returncode,17,'process exit '+phase)
    crash('before_commit')
    check(h.execute('select count(*) from jobs').fetchone()[0],0,'uncommitted rolled back')
    crash('offline')
    check(h.execute('select state from jobs').fetchone()[0],'pending','offline restart')
    crash('ack_lost')
    attempt(root,'retry')
    check(t.execute('select count(*) from launches').fetchone()[0],1,'same session accepted once (mock)')
    check(h.execute('select state from jobs').fetchone()[0],'accepted','retried')
    h.execute("update jobs set state='pending'")
    attempt(root,'reauth')
    check(h.execute('select state from jobs').fetchone()[0],'reconcile','new session stops replay')
    for pos in [1,3,2,2,3]:
        h.execute('begin immediate')
        h.execute("insert or ignore into inbox values(?,?)", ('e'+str(pos),pos))
        while h.execute("select 1 from inbox where pos=(select pos+1 from cursor)").fetchone():
            h.execute("update cursor set pos=pos+1")
        h.commit()
        if pos==3 and h.execute("select count(*) from inbox").fetchone()[0]==2:
            check(h.execute("select pos from cursor").fetchone()[0],1,'gap preserved')
    check(h.execute("select pos,(select count(*) from inbox) from cursor").fetchone(),(3,3),'dedup + contiguous local cursor')
    h.close()
    t.close()

if __name__=='__main__':
    if len(sys.argv)>1:
        attempt(Path(sys.argv[1]),sys.argv[2])
    else:
        with tempfile.TemporaryDirectory() as r:
            run(Path(r))
