"""Synthetic fixtures. No provider, no real user data."""
import sqlite3, sys, tempfile, time, statistics, os
from pathlib import Path
from recovery import check, db
print(sys.version.split()[0],sqlite3.sqlite_version)
with tempfile.TemporaryDirectory() as root:
    path=Path(root)/'live'
    c=db(path)
    c.executescript("""
    create table src(id primary key,principal,kind,epoch);
    create table fact(id primary key,source,principal,body);
    create virtual table idx using fts5(body,tokenize='trigram');
    create trigger index_fact after insert on fact begin
      insert into idx(rowid,body) values(new.id,new.body);
    end;
    create trigger purge after delete on fact begin
      delete from idx where rowid=old.id;
    end;
    insert into src values('a','one','user',1),('b','two','user',1),('c','one','assistant',1);
    """)
    def promote(conn,i,src,epoch,text):
        return conn.execute("""insert into fact select ?,id,principal,? from src
          where id=? and kind='user' and epoch=?""",(i,text,src,epoch)).rowcount
    def recall(conn,q):
        return conn.execute("""select f.id from idx join fact f on f.id=idx.rowid
          where idx match ? and principal='one' order by rank limit 10""",('"'+q+'"',)).fetchall()
    check(promote(c,3,'c',1,'喜欢葡萄柚'),0,'assistant cannot assert user fact')
    promote(c,1,'a',1,'偏爱无糖咖啡')
    promote(c,2,'b',1,'不爱无糖咖啡')
    c.execute('begin')
    c.executemany("insert into fact values(?,'a','one',?)",((i,f'合成行程{i}机场接送确认') for i in range(10,10010)))
    c.commit()
    check(recall(c,'无糖咖啡'),[(1,)],'scope')
    check(recall(c,'咖啡'),[],'negative control: 2-character trigram miss')
    check(c.execute("select id from fact where principal='one' and instr(body,?)>0",('咖啡',)).fetchall(),[(1,)],'literal fallback')
    for q in ('无糖咖啡','机场接送'):
        ms=[]
        for i in range(101):
            t=time.perf_counter()
            recall(c,q)
            ms.append((time.perf_counter()-t)*1000)
        print('warm n=100',q,'p95 ms',round(sorted(ms[1:])[94],3))
    c.execute('pragma wal_checkpoint(truncate)')
    print('10002 rows DB bytes',os.stat(path).st_size)
    backup=db(Path(root)/'old')
    c.backup(backup)
    ledger=db(Path(root)/'ledger')
    ledger.execute('create table deny(source primary key)')
    ledger.execute("insert into deny values('a')")
    def sanitize(conn):
        conn.execute('begin immediate')
        for (source,) in ledger.execute('select source from deny'):
            conn.execute("delete from src where id=?",(source,))
            conn.execute("delete from fact where source=?",(source,))
        conn.commit()
    sanitize(c)
    check(promote(c,4,'a',1,'偏爱无糖咖啡'),0,'late writer denied')
    check(recall(c,'无糖咖啡'),[],'live purge')
    check(recall(backup,'无糖咖啡'),[(1,)],'negative control: stale backup resurrects')
    sanitize(backup)
    check(recall(backup,'无糖咖啡'),[],'restore after independent deny ledger')
    check(backup.execute('select count(*) from idx').fetchone()[0],1,'other principal retained')
    for con in (c,ledger,backup):
        con.close()
