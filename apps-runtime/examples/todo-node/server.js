// The to-do sample again, in Node.js.
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { app, dataDir, HttpError, step } from 'homebot';

function db(sql, ...args) {
  const con = new DatabaseSync(join(dataDir, 'todo.db'));
  try {
    con.exec('create table if not exists items (id integer primary key, text text not null, done integer not null default 0)');
    return con.prepare(sql).all(...args);
  } finally {
    con.close();
  }
}

const addItem = step('add_item', (text, { max_length }) => {
  const kept = text.trim().slice(0, max_length);
  if (!kept) throw new Error('Write what needs doing.');
  db('insert into items (text) values (?)', kept);
}, { settings: { max_length: 200 } });

const listItems = step('list_items', (_, { hide_done }) => db('select * from items where done = 0 or not ? order by id', Number(hide_done)), {
  settings: { hide_done: false },
});

app.get('/api/items', () => listItems());

app.post('/api/items', ({ body }) => {
  addItem(String(body?.text ?? ''));
  return listItems();
});

app.post('/api/items/{item_id}/toggle', ({ params }) => {
  const id = Number(params.item_id);
  if (!Number.isInteger(id)) throw new HttpError(422, 'item_id: must be a whole number');
  db('update items set done = 1 - done where id = ?', id);
  return listItems();
});
