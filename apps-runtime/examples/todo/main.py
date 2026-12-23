# A sample app: a small to-do list kept in SQLite.
import sqlite3
from contextlib import closing

from homebot import app, data_dir, step


def db(sql, *args):
    with closing(sqlite3.connect(data_dir / "todo.db")) as con, con:
        con.execute("create table if not exists items (id integer primary key, text text not null, done integer not null default 0)")
        con.row_factory = sqlite3.Row
        return [dict(r) for r in con.execute(sql, args)]


@step
def add_item(text, *, max_length=200):
    text = text.strip()[:max_length]
    if not text:
        raise ValueError("Write what needs doing.")
    db("insert into items (text) values (?)", text)


@step
def list_items(*, hide_done=False):
    return db("select * from items where done = 0 or not ? order by id", hide_done)


@app.get("/api/items")
def items():
    return list_items()


@app.post("/api/items")
def add(item: dict):
    add_item(str(item.get("text", "")))
    return list_items()


@app.post("/api/items/{item_id}/toggle")
def toggle(item_id: int):
    db("update items set done = 1 - done where id = ?", item_id)
    return list_items()
