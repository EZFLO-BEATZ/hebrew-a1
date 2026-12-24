'use strict';
// Reads an Anki .apkg (a zip holding a SQLite collection) into
// { title, groups: [{ name, decks: [{ id, name, cards: [{ id, kind, f }] }] }] }.
// Deck "Root::Group::Leaf" -> group "Group", deck "Leaf". Cards keep Anki's order.

let SQL = null;

async function loadApkg(buf) {
  SQL ??= await initSqlJs({ locateFile: f => 'vendor/' + f });
  const zip = await JSZip.loadAsync(buf).catch(() => { throw new Error('notApkg'); });
  const entry = zip.file('collection.anki21') || (!zip.file('collection.anki21b') && zip.file('collection.anki2'));
  if (!entry) throw new Error(zip.file('collection.anki21b') ? 'newFormat' : 'notApkg');
  const db = new SQL.Database(await entry.async('uint8array'));
  try {
    const [decksJson, modelsJson] = db.exec('select decks, models from col')[0].values[0];
    const deckNames = JSON.parse(decksJson), models = JSON.parse(modelsJson);
    if (!Object.keys(models).length) throw new Error('newFormat');

    const fieldNames = {};
    for (const [mid, m] of Object.entries(models)) fieldNames[mid] = m.flds.map(x => x.name);

    const decks = new Map(), seen = new Set();
    const rows = db.exec(`select n.guid, n.mid, n.flds, c.did from cards c join notes n on n.id = c.nid
                          order by c.did, c.due, c.ord`)[0]?.values ?? [];
    for (const [guid, mid, flds, did] of rows) {
      if (seen.has(guid)) continue; // one card per note
      seen.add(guid);
      const names = fieldNames[mid] ?? [];
      const f = {};
      flds.split('\x1f').forEach((v, i) => { f[names[i] ?? 'Field ' + (i + 1)] = v; });
      f._order = names.length ? names : Object.keys(f);
      const kind = 'Letter' in f && 'Sound' in f ? 'letter' : 'Hebrew' in f && 'English' in f ? 'vocab'
        : 'Phrase' in f && 'Literal' in f ? 'phrase' : 'Structure' in f && 'Explanation' in f ? 'grammar' : 'generic';
      if (!decks.has(did)) decks.set(did, { id: did, name: deckNames[did]?.name ?? 'Deck', cards: [] });
      decks.get(did).cards.push({ id: guid, kind, f });
    }

    // Group decks by the middle of their name; groups in deck-creation (id) order.
    const groups = new Map(), roots = {};
    for (const d of [...decks.values()].sort((a, b) => a.id - b.id)) {
      const parts = d.name.split('::');
      roots[parts[0]] = (roots[parts[0]] ?? 0) + d.cards.length;
      const g = parts.length > 2 ? parts.slice(1, -1).join(' › ') : '';
      if (!groups.has(g)) groups.set(g, { name: g, decks: [] });
      groups.get(g).decks.push({ ...d, name: parts.length > 1 ? parts.at(-1) : d.name });
    }
    for (const g of groups.values()) g.decks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const title = Object.entries(roots).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Anki';
    if (!groups.size) throw new Error('empty');
    return { title, groups: [...groups.values()] };
  } finally {
    db.close();
  }
}
