'use strict';
const NEW_PER_SESSION = 20;
const INTERVALS = [0, 1, 3, 7, 14, 30, 60]; // days until next review, by Leitner box
const GROUP_LABELS = { 'Alef-Bet': 'Alef-Bet', Vocab: 'Vocabulary', Phrases: 'Phrases', Grammar: 'Grammar' };
const $app = document.getElementById('app');
const S = { col: null, decks: null, imported: false, group: +localStorage.getItem('hebrew-a1-group') || 0, session: null, flipped: false };

// ---------- settings (app-prefixed keys: Emerald shares this origin) ----------
const SET = {
  niqqud: localStorage.getItem('hebrew-a1-niqqud') !== '0',
  translit: localStorage.getItem('hebrew-a1-translit') !== '0',
};
function setSetting(k, on) {
  SET[k] = on; localStorage.setItem('hebrew-a1-' + k, on ? '1' : '0');
  document.body.classList.toggle('no-translit', !SET.translit);
}

// ---------- helpers ----------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Hebrew points and cantillation, minus the punctuation in that block (maqaf, paseq, sof pasuq, nun hafukha).
const MARKS = /[֑-ׇֽֿׁׂׅׄ]/g;
let SPELL = {}; // {voweled word: usual spelling} where dropping the marks isn't enough (שֻׁלְחָן -> שולחן)
const HE_WORD = /[א-ת][א-ת\u0591-\u05bd\u05bf-\u05c7]*/g;
const nq = s => SET.niqqud ? s : s.normalize('NFC').replace(HE_WORD, w => SPELL[w] ?? w).replace(MARKS, '');
const HE_RUN = /(?:־[\u0591-\u05c7]*)?[א-תיִ-ﭏ][֑-״יִ-ﭏ]*(?:[\s\-־'"׳״]+[א-תיִ-ﭏ][֑-״יִ-ﭏ]*)*/g;
const HE = t => `<span lang="he" dir="rtl">${esc(nq(String(t)))}</span>`;
function heText(s) { // plain text -> escaped HTML with every Hebrew run in an RTL span
  s = String(s); let out = '', i = 0;
  for (const m of s.matchAll(HE_RUN)) { out += esc(s.slice(i, m.index)) + HE(m[0]); i = m.index + m[0].length; }
  return out + esc(s.slice(i));
}
const ALLOWED = new Set(['B', 'I', 'U', 'STRONG', 'EM', 'BR', 'SUB', 'SUP', 'SPAN', 'DIV', 'P', 'RUBY', 'RT']);
const DROPPED = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);
function parse(html) { const t = document.createElement('template'); t.innerHTML = html; return t.content; }
function sanitize(html) { // keep simple formatting tags only, no attributes; Hebrew runs become RTL spans
  const walk = node => [...node.childNodes].map(n => {
    if (n.nodeType === 3) return heText(n.textContent);
    if (n.nodeType !== 1 || DROPPED.has(n.tagName)) return '';
    const t = n.tagName.toLowerCase();
    if (!ALLOWED.has(n.tagName)) return walk(n);
    return t === 'br' ? '<br>' : `<${t}>${walk(n)}</${t}>`;
  }).join('');
  return walk(parse(html));
}
const plain = html => parse(html).textContent.trim();
const heField = html => `<span lang="he" dir="rtl">${sanitize(html ?? '')}</span>`; // a field that is all Hebrew
const json = (s, fallback) => { try { return JSON.parse(s || 'null') ?? fallback; } catch { return fallback; } };
const today = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 6e4) / 864e5);
let ANIM = new Set(); // English words that have an animation in anim/<word>.svg

// ---------- audio: pre-made clips in audio/, listed in audio/index.json ----------
let AUDIO = new Set();
const CLIP = /^[\w.-]+\.(m4a|mp3|aac|ogg|opus|wav)$/;
const hasClip = f => CLIP.test(f) && AUDIO.has(f);
const sayBtn = file => { file = plain(String(file ?? '')); return hasClip(file) ? `<button class="say" data-audio="${esc(file)}" aria-label="Play audio">🔊</button>` : ''; };
let player = null;
function play(file) {
  if (!hasClip(file)) return;
  player?.pause();
  player = new Audio('audio/' + file);
  player.play()?.catch?.(() => {});
}
const bindAudio = () => $app.querySelectorAll('[data-audio]').forEach(b => b.onclick = e => { e.stopPropagation(); play(b.dataset.audio); });

// ---------- progress (Leitner boxes, stored on this device) ----------
const PKEY = 'hebrew-a1-progress-v1';
let progress = JSON.parse(localStorage.getItem(PKEY) || '{}'); // guid -> [box, dueDay]
const saveProgress = () => localStorage.setItem(PKEY, JSON.stringify(progress));
function answer(card, good) {
  const box = good ? Math.min((progress[card.id]?.[0] ?? 0) + 1, INTERVALS.length - 1) : 0;
  progress[card.id] = [box, today() + INTERVALS[box]];
  saveProgress();
}
const isDue = c => progress[c.id] && progress[c.id][1] <= today();
const reviewed = d => d.cards.filter(c => c.kind === 'vocab' && progress[c.id]); // words answered at least once
const state = c => !progress[c.id] ? 'new' : progress[c.id][0] ? 'learned' : 'learning';
function stats(cards) {
  let learned = 0, due = 0;
  for (const c of cards) { if (state(c) === 'learned') learned++; if (isDue(c)) due++; }
  return { total: cards.length, learned, due };
}
const bar = st => `<div class="prog"><i style="width:${st.total ? (100 * st.learned / st.total).toFixed(1) : 0}%"></i></div>`;
const summary = st => `<div class="nums"><span><b>${st.learned}</b> / ${st.total} learned</span><span><b>${st.due}</b> due</span></div>${bar(st)}`;

// ---------- saved import (IndexedDB) ----------
function idb(mode, fn) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('hebrew-a1-pwa', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const tx = r.result.transaction('files', mode), q = fn(tx.objectStore('files'));
      tx.oncomplete = () => res(q.result);
      tx.onerror = () => rej(tx.error);
    };
  });
}
const getImported = () => idb('readonly', s => s.get('apkg'));
const setImported = buf => idb('readwrite', s => buf ? s.put(buf, 'apkg') : s.delete('apkg'));
const loadBuiltin = async () => loadApkg(await (await fetch('decks/hebrew-a1.apkg')).arrayBuffer());

function useCollection(col, imported) {
  S.col = col; S.imported = imported; S.session = null;
  S.decks = new Map(col.groups.flatMap(g => g.decks.map(d => [String(d.id), d])));
  if (!col.groups[S.group]) S.group = 0;
}

// ---------- card rendering ----------
const block = (label, body, cls = '') => `<div class="block ${cls}"><div class="label">${label}</div>${body}</div>`;
const trLine = (s, cls = '') => s ? `<div class="translit ${cls}">${esc(plain(s))}</div>` : '';
const formHtml = x => x && typeof x === 'object'
  ? `<span class="form">${HE(x.he ?? '')}${x.translit ? `<span class="translit">${esc(x.translit)}</span>` : ''}</span>` : '';
const example = (he, tr, en, audio) => plain(he ?? '') ? block('Example',
  `<p class="he-line">${heField(he)}${sayBtn(audio)}</p>${trLine(tr)}<p class="en">${sanitize(en ?? '')}</p>`) : '';

const PRESENT = [[['masc.', 'ms'], ['masc.', 'mp']], [['fem.', 'fs'], ['fem.', 'fp']]];
const PAST = [[['I', '1s'], ['we', '1p']], [['you m.', '2ms'], ['you m.', '2mp']], [['you f.', '2fs'], ['you f.', '2fp']],
  [['he', '3ms'], ['they', '3p', 2]], [['she', '3fs']]];
function conjTable(title, layout, data) {
  if (!data || typeof data !== 'object') return '';
  const cell = ([who, k, span]) => `<td${span ? ` rowspan="${span}"` : ''}><span class="who">${who}</span>${formHtml(data[k]) || '–'}</td>`;
  return `<table class="conj"><caption>${title}</caption><thead><tr><th>Singular</th><th>Plural</th></tr></thead><tbody>`
    + layout.map(r => `<tr>${r.map(cell).join('')}</tr>`).join('') + '</tbody></table>';
}

function renderCard(c, flipped) {
  const f = n => sanitize(c.f[n] ?? '');
  const has = n => plain(c.f[n] ?? '') !== '';
  if (c.kind === 'letter') {
    const front = `<div class="glyph">${heField(c.f.Letter)}</div>`;
    if (!flipped) return front;
    const fact = (label, n, he) => has(n) ? `<div class="fact"><span class="label">${label}</span><span${he ? ' class="final"' : ''}>${he ? heField(c.f[n]) : f(n)}</span></div>` : '';
    const ex = json(c.f.Examples, []);
    return front + `<div class="meta name-line">${heField(c.f.Name)}${trLine(c.f.NameTranslit, 'phon')}${sayBtn(c.f.Audio)}</div><hr>`
      + `<div class="sound">${f('Sound')}</div>`
      + `<div class="facts">${fact('Final form', 'FinalForm', true)}${fact('Dagesh', 'Dagesh')}${fact('Look-alikes', 'Lookalikes')}</div>`
      + (Array.isArray(ex) && ex.length ? block('Examples', `<ul class="examples">${ex.map(x => `<li><span class="ex-he">${HE(x.he ?? '')}${sayBtn(x.audio)}</span>`
        + `${x.translit ? `<span class="translit">${esc(x.translit)}</span>` : ''}<span class="ex-en">${esc(x.en ?? '')}</span></li>`).join('')}</ul>`) : '');
  }
  if (c.kind === 'vocab') {
    const front = `<div class="word">${heField(c.f.Hebrew)}</div>${trLine(c.f.Translit, 'phon')}`
      + `<div class="meta">${sayBtn(c.f.Audio)}${has('POS') ? `<span class="pos">${f('POS')}</span>` : ''}${has('Gender') ? `<span class="lvl">${f('Gender')}</span>` : ''}</div>`;
    if (!flipped) return front;
    const en = plain(c.f.English ?? '').toLowerCase(), forms = json(c.f.Forms, {}), table = json(c.f.VerbTable, null);
    const formRows = Object.entries(forms && typeof forms === 'object' ? forms : {}).map(([k, x]) => `<div class="fact"><span class="label">${esc(k)}</span>${formHtml(x)}</div>`).join('');
    const rootLine = has('Root') || has('Binyan')
      ? `<div class="fact"><span class="label">Root</span><span>${has('Root') ? heField(c.f.Root) : ''}${has('Binyan') ? ` <span class="binyan">${f('Binyan')}</span>` : ''}</span></div>` : '';
    return front + '<hr>' + (ANIM.has(en) ? `<img class="anim" src="anim/${encodeURIComponent(en)}.svg" alt="">` : '')
      + `<div class="gloss">${f('English')}</div>`
      + (formRows || rootLine ? `<div class="facts">${formRows}${rootLine}</div>` : '')
      + (table ? `<div class="tables">${table.present ? conjTable('Present', PRESENT, table.present) : ''}${table.past ? `<details class="past"${table.present ? '' : ' open'}><summary>Past tense</summary>${conjTable('Past', PAST, table.past)}</details>` : ''}</div>` : '')
      + example(c.f.ExampleHE, c.f.ExampleTranslit, c.f.ExampleEN, c.f.ExampleAudio);
  }
  if (c.kind === 'phrase') {
    const front = `<div class="word phrase">${heField(c.f.Phrase)}</div>${trLine(c.f.Translit, 'phon')}<div class="meta">${sayBtn(c.f.Audio)}</div>`;
    if (!flipped) return front;
    return front + `<hr><div class="gloss">${f('English')}</div>`
      + (has('Literal') ? block('Literally', `<p>${f('Literal')}</p>`) : '')
      + (has('Usage') ? block('When to use it', `<p>${f('Usage')}</p>`) : '');
  }
  if (c.kind === 'grammar') {
    const n = practiceOf(c).length;
    const front = `<div class="structure">${f('Structure')}</div>`
      + (n ? `<a class="btn practice" href="#practice/${locate(c)}">✏️ Practice · ${n} questions</a>` : '');
    if (!flipped) return front;
    const t = tableFor(c);
    return front + `<hr><div class="expl">${f('Explanation')}</div>`
      + (t ? `<a class="btn practice see-table" href="#tables/${t.id}">📋 See table · ${esc(t.title)}</a>` : '')
      + example(c.f.ExampleHE, c.f.ExampleTranslit, c.f.ExampleEN, c.f.Audio);
  }
  const [first, ...rest] = c.f._order;
  const front = `<div class="word">${f(first)}</div>`;
  if (!flipped) return front;
  return front + '<hr>' + rest.filter(n => plain(c.f[n] ?? '')).map(n => block(esc(n), `<p>${f(n)}</p>`)).join('');
}
const FRONT = { letter: 'Letter', vocab: 'Hebrew', phrase: 'Phrase', grammar: 'Structure' };
const BACK = { letter: 'NameTranslit', vocab: 'English', phrase: 'English', grammar: 'Explanation' };
const frontText = c => plain(c.f[FRONT[c.kind] ?? c.f._order[0]] ?? '');
const backText = c => plain(c.f[BACK[c.kind] ?? c.f._order[1]] ?? '');

// ---------- practice ----------
let TOPICS = {}; // deck id -> practice topics for a vocabulary unit, from practice/vocab.json
const MIXED = 12; // questions in a mixed round
function practiceOf(c) { // questions from the card's hidden Practice field (see docs/CARD_CONTRACT.md)
  try { const q = JSON.parse(c?.f.Practice || '[]'); return Array.isArray(q) ? q : []; } catch { return []; }
}
function locate(c) { // "deckId/index" for a card, for the practice route
  for (const [id, d] of S.decks) { const i = d.cards.indexOf(c); if (i >= 0) return `${id}/${i}`; }
  return '';
}
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
// set: { questions, title (HTML), back (label of the button that leaves the results) }
function practiceView(set) {
  const qs = shuffle(set.questions.map((q, i) => ({ ...q, _i: i }))).map(q => q.type === 'order'
    ? { ...q, pool: shuffle(q.tiles.map((t, k) => ({ t, k }))), placed: [] }
    : { ...q, opts: shuffle(q.options.map((o, k) => ({ o, k, fb: q.feedback?.[k] ?? '' }))) });
  const P = { i: 0, score: 0, done: false };
  const close = () => history.length > 1 ? history.back() : (location.hash = '#');
  const draw = () => {
    const q = qs[P.i], head = `<header class="bar"><button class="icon" id="close" aria-label="Close">✕</button>`
      + `<h1 class="count">${P.i < qs.length ? `Practice ${P.i + 1} / ${qs.length}` : 'Practice'}</h1><span></span></header>`;
    if (!q) {
      const pct = qs.length ? Math.round(100 * P.score / qs.length) : 0;
      $app.innerHTML = head + `<div class="done"><div class="big">${pct >= 80 ? '🎉' : pct >= 50 ? '👍' : '💪'}</div>`
        + `<h2>${P.score} / ${qs.length}</h2><p class="pct">${pct}%</p><p>${set.title}</p>`
        + `<button class="btn primary" id="again">Try again</button><button class="btn" id="back">${set.back}</button></div>`;
      $app.querySelector('#again').onclick = () => practiceView(set);
      $app.querySelector('#back').onclick = close;
    } else {
      const fbFor = k => q.opts.find(x => x.k === k)?.fb ?? '';
      const after = (q.translit ? `<p class="translit">${esc(q.translit)}</p>` : '');
      let body = '', foot = '';
      if (q.type === 'order') {
        const tile = (x, where) => `<button class="tile" data-${where}="${x.k}">${HE(x.t)}</button>`;
        body = `<p class="prompt">${heText(q.en ?? '')}</p><div class="line ${P.done ? (P.right ? 'right' : 'wrong') : ''}" dir="rtl">`
          + `${q.placed.map(x => tile(x, 'out')).join('') || '<span class="hint" dir="ltr">Tap the words in order</span>'}<span class="end">${esc(q.end ?? '')}</span></div>`
          + `<div class="pool" dir="rtl">${q.pool.map(x => tile(x, 'in')).join('')}</div>`;
        if (P.done) {
          body += `<div class="feedback ${P.right ? 'right' : 'wrong'}">${P.right ? '✓ Correct' : '✗ The answer is'}`
            + `<p class="he-line">${HE(q.tiles.join(' ') + (q.end ?? ''))}${sayBtn(q.audio)}</p>${after}<p>${heText(q.explain ?? '')}</p></div>`;
        } else foot = `<button class="btn primary" id="check" ${q.pool.length ? 'disabled' : ''}>Check</button>`;
      } else {
        const he = q.type === 'gap' || q.type === 'reply'; // the options are Hebrew
        const opt = x => he ? HE(x.o) : q.type === 'read' ? `<span class="opt-tr">${esc(x.o)}</span>` : heText(x.o);
        if (q.type === 'read') {
          body = `<p class="prompt">How do you read it?</p><p class="read-word">${HE(q.word ?? '')}${P.done ? sayBtn(q.audio) : ''}</p>`;
        } else if (q.type === 'listen') { // the words stay hidden until answered, unless there is no clip to play
          const heard = `<p class="sent he-line" dir="rtl">${HE(q.sentence)}${sayBtn(q.audio)}</p>`;
          body = (P.done ? heard + after : hasClip(q.audio) ? `<button class="listen" data-audio="${esc(q.audio)}" aria-label="Play audio">🔊</button>` : heard)
            + `<p class="prompt">${heText(q.question ?? '')}</p>`;
        } else if (q.type === 'reply') {
          body = `<p class="prompt">${heText(q.prompt ?? '')}</p>` + (q.line ? `<p class="sent he-line" dir="rtl">${HE(q.line)}${sayBtn(q.lineAudio)}</p>` : '');
        } else if (q.type === 'meaning') {
          body = `<p class="sent he-line" dir="rtl">${HE(q.sentence)}${sayBtn(q.audio)}</p>${after}<p class="prompt">${heText(q.question ?? '')}</p>`;
        } else {
          const [pre, post = ''] = String(q.sentence).split('___');
          const gap = P.done ? `<b>${esc(nq(q.options[q.answer]))}</b>` : '<span class="blank">_____</span>';
          body = `<p class="prompt">${heText(q.prompt ?? 'Choose the right word')}</p><p class="sent he-line" dir="rtl"><span lang="he" dir="rtl">${esc(nq(pre))}${gap}${esc(nq(post))}</span>${P.done ? sayBtn(q.audio) : ''}</p>`;
        }
        body += `<div class="opts">${q.opts.map(x => `<button class="opt ${P.done ? (x.k === q.answer ? 'right' : x.k === P.pick ? 'wrong' : 'dim') : ''}" data-k="${x.k}" ${he ? 'dir="rtl"' : ''} ${P.done ? 'disabled' : ''}>${opt(x)}</button>`).join('')}</div>`;
        if (P.done) body += `<div class="feedback ${P.right ? 'right' : 'wrong'}">${P.right ? '✓ ' : '✗ '}${heText(fbFor(P.pick))}`
          + (P.right ? '' : `<p>✓ ${opt({ o: q.options[q.answer] })}: ${heText(fbFor(q.answer))}</p>`)
          + (q.type === 'reply' ? `<p class="he-line">${HE(q.options[q.answer])}${sayBtn(q.audio)}</p>` : '')
          + (he ? after : '') + (he || q.type === 'listen' ? `<p class="en">${esc(q.en ?? '')}</p>` : '') + '</div>';
      }
      if (P.done) foot = `<button class="btn primary" id="next">${P.i + 1 < qs.length ? 'Next' : 'See results'}</button>`;
      $app.innerHTML = `<div class="viewer">${head}<main class="card practice-q" data-q="${q._i}">${body}</main><footer class="actions">${foot}</footer></div>`;
      const finish = right => { P.done = true; P.right = right; if (right) P.score++; draw(); };
      $app.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { P.pick = +b.dataset.k; finish(P.pick === q.answer); });
      if (!P.done) {
        $app.querySelectorAll('[data-in]').forEach(b => b.onclick = () => { const k = +b.dataset.in; q.placed.push(q.pool.find(x => x.k === k)); q.pool = q.pool.filter(x => x.k !== k); draw(); });
        $app.querySelectorAll('[data-out]').forEach(b => b.onclick = () => { const k = +b.dataset.out; q.pool.push(q.placed.find(x => x.k === k)); q.placed = q.placed.filter(x => x.k !== k); draw(); });
      }
      $app.querySelector('#check')?.addEventListener('click', () => finish(q.placed.map(x => x.t).join(' ') === q.tiles.join(' ')));
      $app.querySelector('#next')?.addEventListener('click', () => { P.i++; P.done = false; scrollTo(0, 0); draw(); });
      bindAudio();
      if (q.type === 'listen' && !P.done) play(q.audio);
    }
    $app.querySelector('#close').onclick = close;
  };
  draw();
}

function topicsView(d) {
  const row = (key, icon, title, about) => `<li><a href="#drill/${d.id}/${key}"><span class="num">${icon}</span>`
    + `<span class="name">${esc(title)}<small>${esc(about)}</small></span><span class="chev">›</span></a></li>`;
  $app.innerHTML = `
    <header class="bar"><a class="icon" href="#deck/${d.id}" aria-label="Back">‹</a><h1>Practice</h1></header>
    <ul class="list">${TOPICS[d.id].map((t, i) => row(t.id, i + 1, t.title, `${t.about} · ${t.questions.length} questions`)).join('')}
      ${row('mixed', '🔀', 'Mixed', `${MIXED} questions from all the topics`)}</ul>`;
}
function drillView(d, key) {
  const back = 'Back to the topics';
  if (key === 'mixed') {
    const all = TOPICS[d.id].flatMap(t => t.questions);
    return practiceView({ get questions() { return shuffle(all).slice(0, MIXED); }, title: 'Mixed', back }); // a new pick on every try
  }
  const t = TOPICS[d.id].find(x => x.id === key);
  if (!t) return topicsView(d);
  practiceView({ questions: t.questions, title: esc(t.title), back });
}

// ---------- reference tables (tables.json, made by pipeline/tables.py) ----------
let TABLES = []; // { id, title, about, cards: [guids of the grammar cards that link to it], sections }
const tableFor = c => TABLES.find(t => t.cards.includes(c.id));
const tableRow = (href, icon, title, about) => `<li><a href="${href}"><span class="num">${icon}</span>`
  + `<span class="name">${esc(title)}<small>${esc(about)}</small></span><span class="chev">›</span></a></li>`;
function tablesView() {
  $app.innerHTML = `
    <header class="bar"><a class="icon" href="#" aria-label="Back">‹</a><h1>Tables</h1></header>
    <ul class="list">${TABLES.map((t, i) => tableRow(`#tables/${t.id}`, i + 1, t.title, t.about)).join('')}</ul>`;
}
function tableView(t) {
  const cell = c => typeof c === 'string' ? `<td class="lab">${heText(c)}</td>`
    : `<td>${c.en ? `<span class="who">${esc(c.en)}</span>` : ''}${hasClip(c.audio) ? `<button class="hear" data-audio="${esc(c.audio)}">${formHtml(c)}</button>` : formHtml(c)}</td>`;
  const section = s => `<section class="ref"><h2>${esc(s.title)}</h2>${s.note ? `<p>${sanitize(s.note)}</p>` : ''}`
    + `<table class="conj n${s.cols.length}">${s.cols.some(Boolean) ? `<thead><tr>${s.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>` : ''}`
    + `<tbody>${s.rows.map(r => `<tr>${r.map(cell).join('')}</tr>`).join('')}</tbody></table>`
    + (s.examples ? `<ul class="examples">${s.examples.map(x => `<li><span class="ex-he">${HE(x.he)}${sayBtn(x.audio)}</span><span class="translit">${esc(x.translit)}</span><span class="ex-en">${esc(x.en ?? '')}</span></li>`).join('')}</ul>` : '')
    + '</section>';
  $app.innerHTML = `
    <header class="bar"><a class="icon" href="${S.from ?? '#tables'}" aria-label="Back">‹</a><h1>${esc(t.title)}</h1></header>
    <p class="note">Tap a Hebrew word to hear it.</p>${t.sections.map(section).join('')}`;
  bindAudio();
}

// ---------- views ----------
function render() {
  const [view, a, b] = location.hash.slice(1).split('/');
  S.flipped = S.from === location.hash; // back from a table: the card is still open
  if (view !== 'tables') S.from = null;
  scrollTo(0, 0);
  if (view === 'deck' && S.decks.has(a)) return deckView(S.decks.get(a));
  if (view === 'browse' && S.decks.has(a)) return cardView({ mode: 'browse', deck: S.decks.get(a), i: +b || 0 });
  if (view === 'study' && (S.decks.has(a) || S.col.groups[+a?.match(/^g(\d+)$/)?.[1]])) return studyView(a);
  if (view === 'review' && S.decks.has(a)) return reviewView(S.decks.get(a));
  if (view === 'practice' && S.decks.has(a) && practiceOf(S.decks.get(a).cards[+b]).length) {
    const c = S.decks.get(a).cards[+b];
    return practiceView({ questions: practiceOf(c), title: sanitize(c.f.Structure ?? ''), back: 'Back to the card' });
  }
  if (view === 'topics' && S.decks.has(a) && TOPICS[a]) return topicsView(S.decks.get(a));
  if (view === 'drill' && S.decks.has(a) && TOPICS[a]) return drillView(S.decks.get(a), b);
  if (view === 'tables' && TABLES.length) return TABLES.some(t => t.id === a) ? tableView(TABLES.find(t => t.id === a)) : tablesView();
  if (view === 'menu') return menuView();
  homeView();
}

function homeView() {
  const g = S.col.groups[S.group];
  const st = stats(g.decks.flatMap(d => d.cards));
  const tabs = S.col.groups.length > 1
    ? `<nav class="seg">${S.col.groups.map((x, i) => `<button data-g="${i}" class="${i === S.group ? 'on' : ''}">${esc(GROUP_LABELS[x.name] ?? (x.name || 'Decks'))}</button>`).join('')}</nav>` : '';
  $app.innerHTML = `
    <header class="bar"><h1>${esc(S.col.title)}</h1><a class="icon" href="#menu" aria-label="Settings">⋯</a></header>
    ${tabs}
    <section class="summary">${summary(st)}
      <a class="btn primary" href="#study/g${S.group}">Study</a>
      <p class="hint">Due reviews first, then up to ${NEW_PER_SESSION} new cards in course order.</p>
    </section>
    <ul class="list">${g.name === 'Grammar' && TABLES.length ? tableRow('#tables', '📋', 'Tables', TABLES.map(t => t.title).join(', ')) : ''}${g.decks.map(deckRow).join('')}</ul>`;
  $app.querySelectorAll('[data-g]').forEach(b => b.onclick = () => {
    S.group = +b.dataset.g; localStorage.setItem('hebrew-a1-group', S.group); homeView();
  });
}

function deckRow(d) {
  const st = stats(d.cards), m = d.name.match(/^(\d+)\s+(.*)$/);
  return `<li><a href="#deck/${d.id}"><span class="num">${m ? m[1] : '•'}</span>
    <span class="name">${esc(m ? m[2] : d.name)}<small>${st.learned} / ${st.total}${st.due ? ` · <em>${st.due} due</em>` : ''}</small>${bar(st)}</span>
    <span class="chev">›</span></a></li>`;
}

function deckView(d) {
  const n = reviewed(d).length;
  $app.innerHTML = `
    <header class="bar"><a class="icon" href="#" aria-label="Back">‹</a><h1>${esc(d.name)}</h1></header>
    <section class="summary">${summary(stats(d.cards))}
      <div class="row"><a class="btn primary" href="#study/${d.id}">Study</a><a class="btn" href="#browse/${d.id}/0">Browse</a></div>
      ${n ? `<a class="btn practice" href="#review/${d.id}">🔀 Random review · ${n} word${n === 1 ? '' : 's'}</a>` : ''}
      ${TOPICS[d.id] ? `<a class="btn practice" href="#topics/${d.id}">✏️ Practice</a>` : ''}
    </section>
    <ul class="cards">${d.cards.map((c, i) => `<li><a href="#browse/${d.id}/${i}"><span class="dot ${state(c)}"></span><b>${heText(frontText(c))}</b>${c.f.POS ? `<i class="pos">${esc(plain(c.f.POS))}</i>` : ''}<span>${heText(backText(c))}</span></a></li>`).join('')}</ul>`;
}

function studyView(scope) {
  if (!S.session || S.session.scope !== scope) {
    const cards = scope[0] === 'g' ? (S.col.groups[+scope.slice(1)]?.decks.flatMap(d => d.cards) ?? []) : (S.decks.get(scope)?.cards ?? []);
    const fresh = cards.filter(c => !progress[c.id]).slice(0, NEW_PER_SESSION);
    S.session = { scope, queue: [...cards.filter(isDue), ...fresh], done: 0, back: scope[0] === 'g' ? '#' : `#deck/${scope}` };
  }
  cardView({ mode: 'study' });
}

function reviewView(d) { // every reviewed word of a unit, due or not, in a new random order each time
  S.session = { scope: `review/${d.id}`, queue: shuffle(reviewed(d)), done: 0, back: `#deck/${d.id}`, extra: true };
  cardView({ mode: 'study' });
}

function cardView(o) {
  let card, counter, back, n = 0;
  if (o.mode === 'study') {
    const s = S.session;
    if (!s.queue.length) return doneView();
    card = s.queue[0]; counter = `${s.queue.length} left`; back = s.back;
  } else {
    n = o.deck.cards.length; o.i = Math.min(Math.max(o.i, 0), n - 1);
    card = o.deck.cards[o.i]; counter = `${o.i + 1} / ${n}`; back = `#deck/${o.deck.id}`;
  }
  const browse = o.mode === 'browse', f = S.flipped;
  $app.innerHTML = `
    <div class="viewer">
      <header class="bar"><a class="icon" href="${back}" aria-label="Close">✕</a><h1 class="count">${counter}</h1><span class="dot ${state(card)}"></span></header>
      <main class="card ${f ? 'flipped' : ''} ${card.kind}" id="card">${renderCard(card, f)}</main>
      <footer class="actions">
        ${browse ? `<button class="nav" data-go="-1" ${o.i === 0 ? 'disabled' : ''} aria-label="Previous">‹</button>` : ''}
        ${f ? `<button class="btn again" data-a="0">Again</button><button class="btn good" data-a="1">Got it</button>`
            : `<button class="btn primary" data-flip>Show answer</button>`}
        ${browse ? `<button class="nav" data-go="1" ${o.i === n - 1 ? 'disabled' : ''} aria-label="Next">›</button>` : ''}
      </footer>
    </div>`;
  const $ = q => $app.querySelector(q);
  const go = d => { if (o.i + d >= 0 && o.i + d < n) location.replace(`#browse/${o.deck.id}/${o.i + d}`); };
  const flip = () => { if (!S.flipped) { S.flipped = true; cardView(o); } };
  $('#card').onclick = flip;
  $app.querySelectorAll('.practice').forEach(a => a.addEventListener('click', e => e.stopPropagation()));
  $app.querySelector('.see-table')?.addEventListener('click', () => { S.from = location.hash; });
  bindAudio();
  if (!f) $('[data-flip]').onclick = flip;
  $app.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(+b.dataset.go));
  $app.querySelectorAll('[data-a]').forEach(b => b.onclick = () => {
    const good = b.dataset.a === '1';
    // In a random review, knowing a word before it is due must not push its next review further away.
    if (!(S.session?.extra && !browse && good && !isDue(card))) answer(card, good);
    S.flipped = false;
    if (browse) return o.i < n - 1 ? go(1) : (location.hash = back);
    const s = S.session;
    s.queue.shift();
    if (good) s.done++; else s.queue.push(card); // missed cards come back later in this session
    cardView(o);
  });
  if (browse) { // swipe left/right to move between cards
    let x0 = null;
    $('#card').ontouchstart = e => { x0 = e.touches[0].clientX; };
    $('#card').ontouchend = e => {
      const dx = e.changedTouches[0].clientX - (x0 ?? 0);
      if (x0 !== null && Math.abs(dx) > 60) { e.preventDefault(); go(dx < 0 ? 1 : -1); }
      x0 = null;
    };
  }
}

function doneView() {
  const { back, done } = S.session;
  S.session = null;
  $app.innerHTML = `
    <header class="bar"><a class="icon" href="${back}" aria-label="Close">✕</a><h1></h1></header>
    <div class="done"><div class="big">🎉</div><h2>All done</h2>
      <p>${done ? `You finished ${done} card${done === 1 ? '' : 's'}.` : 'Nothing to study right now.'}</p>
      <a class="btn primary" href="${back}">Back</a></div>`;
}

function menuView() {
  const count = S.col.groups.reduce((t, g) => t + g.decks.reduce((u, d) => u + d.cards.length, 0), 0);
  const toggle = (id, label, sub) => `<li><label class="row-btn toggle"><span class="name">${label}<small>${sub}</small></span>`
    + `<input type="checkbox" class="switch" id="${id}" ${SET[id] ? 'checked' : ''}></label></li>`;
  $app.innerHTML = `
    <header class="bar"><a class="icon" href="#" aria-label="Back">‹</a><h1>Settings</h1></header>
    <ul class="list menu">
      ${toggle('niqqud', 'Show niqqud', `The vowel points: <span lang="he" dir="rtl">שָׁלוֹם</span> or <span lang="he" dir="rtl">שלום</span>`)}
      ${toggle('translit', 'Show transliteration', 'Latin spelling with the stress marked: shalóm')}
    </ul>
    <ul class="list menu">
      <li><label class="row-btn">Import an Anki deck (.apkg)<input type="file" id="file" hidden></label></li>
      ${S.imported ? '<li><button class="row-btn" id="builtin">Use the built-in Hebrew A1 deck</button></li>' : ''}
      <li><button class="row-btn danger" id="reset">Reset progress</button></li>
    </ul>
    <ul class="list menu">
      <li><a class="row-btn" href="attribution.html"><span class="name">Credits and licences</span><span class="chev">›</span></a></li>
    </ul>
    <p class="note">Current deck: ${esc(S.col.title)} (${count} cards). Progress is saved on this device only.</p>`;
  const $ = q => $app.querySelector(q);
  $('#niqqud').onchange = e => setSetting('niqqud', e.target.checked);
  $('#translit').onchange = e => setSetting('translit', e.target.checked);
  $('#file').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    $app.innerHTML = '<div class="loading">Importing…</div>';
    try {
      const buf = await file.arrayBuffer();
      const col = await loadApkg(buf);
      await setImported(buf);
      useCollection(col, true);
      location.hash = '';
    } catch (err) {
      console.error(err);
      alert({
        newFormat: 'This .apkg uses the new Anki format. Export it again with "Support older Anki versions" ticked.',
        notApkg: 'This is not an .apkg file.',
      }[err.message] ?? 'Could not import this file.');
      menuView();
    }
  };
  if (S.imported) $('#builtin').onclick = async () => {
    await setImported(null);
    useCollection(await loadBuiltin(), false);
    location.hash = '';
  };
  $('#reset').onclick = () => {
    if (!confirm('Delete all progress on this device?')) return;
    progress = {}; saveProgress(); S.session = null;
    location.hash = '';
  };
}

// ---------- start ----------
(async () => {
  setSetting('translit', SET.translit);
  $app.innerHTML = '<div class="loading">Loading…</div>';
  try {
    const buf = await getImported();
    if (buf) useCollection(await loadApkg(buf), true);
  } catch (e) { console.warn('saved import failed, using built-in deck', e); }
  try {
    if (!S.col) useCollection(await loadBuiltin(), false);
  } catch (e) {
    console.error(e);
    $app.innerHTML = '<div class="loading">Could not load the deck.</div>';
    return;
  }
  const list = url => fetch(url).then(r => r.ok ? r.json() : []).catch(() => []);
  const [anim, audio, spell, topics, tables] = await Promise.all(['anim/index.json', 'audio/index.json', 'spelling.json', 'practice/vocab.json', 'tables.json'].map(list));
  SPELL = spell;
  TOPICS = topics;
  TABLES = tables;
  ANIM = new Set(anim);
  AUDIO = new Set(Array.isArray(audio) ? audio : Object.values(audio)); // {spoken text: file} or [file]
  addEventListener('hashchange', render);
  render();
})();
