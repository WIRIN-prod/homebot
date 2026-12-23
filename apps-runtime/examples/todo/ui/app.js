const list = document.getElementById('items');
const input = document.getElementById('text');
const error = document.getElementById('error');

async function call(path, body) {
  error.textContent = '';
  try {
    const r = await fetch(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    show(data);
    return true;
  } catch (e) { error.textContent = e.message; return false; }
}

function show(items) {
  list.replaceChildren(...items.map((item) => {
    const li = document.createElement('li');
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!item.done;
    box.addEventListener('change', () => call(`api/items/${item.id}/toggle`, {}));
    label.append(box, item.text);
    li.append(label);
    return li;
  }));
}

document.getElementById('add').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await call('api/items', { text: input.value })) input.value = '';
});
call('api/items');
