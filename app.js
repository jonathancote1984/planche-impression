/* Planche d'impression — logique
   Toutes les dimensions physiques sont conservées en millimètres (mm) dans l'état,
   puis écrites telles quelles (unité CSS `mm`) dans le DOM : l'impression sort à
   l'échelle 1:1 dès que le navigateur imprime à 100 %. */
'use strict';

/* ────────────────────────── Constantes ────────────────────────── */
const LS_KEY = 'planche-impression:v1';
const FORMATS = {
  letter: { w: 215.9, h: 279.4 },   // 8,5 × 11 po
  a4:     { w: 210,   h: 297   },
};
const UNIT_MM = { mm: 1, cm: 10, in: 25.4 };
const UNIT_SUFFIX = { mm: 'mm', cm: 'cm', in: 'po' };
const PRESETS = [
  { w: 50.8,  h: 76.2  },  // 2 × 3 po
  { w: 76.2,  h: 101.6 },  // 3 × 4 po
  { w: 101.6, h: 152.4 },  // 4 × 6 po
  { w: 127,   h: 177.8 },  // 5 × 7 po
  { w: 50.8,  h: 50.8  },  // 2 × 2 po
  { w: 88.9,  h: 50.8  },  // 3,5 × 2 po
];
const MIN_MM = 5;           // plus petite dimension acceptée
const MAX_PER_PAGE = 400;   // garde-fou DOM
const MAX_COPIES = 99;
const PX_PER_MM = 96 / 25.4;

const DEFAULTS = {
  unit: 'mm',
  pageFormat: 'letter',
  cellW: 50.8,
  cellH: 76.2,
  fit: 'cover',
  orient: 'auto',        // auto | portrait | landscape
  margin: 8,
  gap: 2,
  autoRotate: true,
  cutLines: true,
  ruler: true,
  hideModal: false,
};

/* ────────────────────────── État ────────────────────────── */
let state = { ...DEFAULTS, items: [], page: 0 };
let uid = 0;
let lastLayout = null;
let flat = [];        // une entrée par copie, dans l'ordre d'impression
let dragId = null;
let toastTimer = null;
let resizeTimer = null;

/* ────────────────────────── Utilitaires ────────────────────────── */
const $ = (sel) => document.querySelector(sel);
const U = {};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function fmtNum(n) {
  const r = Math.round(n * 1000) / 1000;
  return String(r);
}
function toUnit(mm) { return mm / UNIT_MM[state.unit]; }
function fromUnit(v) { return v * UNIT_MM[state.unit]; }
function fmtField(mm) { return fmtNum(toUnit(mm)); }
function parseNum(str) {
  if (typeof str !== 'string') return NaN;
  const n = parseFloat(str.trim().replace(',', '.').replace(/\s+/g, ''));
  return Number.isFinite(n) ? n : NaN;
}
function totalSlots() { return state.items.reduce((a, it) => a + it.copies, 0); }

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
}

/* ────────────────────────── Disposition ────────────────────────── */
/* Calcule la grille : combien de colonnes/rangées tiennent sur la feuille, dans les
   deux orientations si l'optimisation est active, et garde celle qui donne le plus
   d'images par feuille. La grille est centrée sur la page. */
function computeLayout() {
  const base = FORMATS[state.pageFormat] || FORMATS.letter;
  const margin = state.ruler ? Math.max(state.margin, 8) : state.margin;
  const gap = Math.max(0, state.gap);
  const cw = state.cellW, ch = state.cellH;
  const total = totalSlots();

  const tryOri = (pw, ph, rotated) => {
    const uw = pw - 2 * margin, uh = ph - 2 * margin;
    const cols = (cw >= MIN_MM && uw >= cw) ? Math.floor((uw + gap) / (cw + gap)) : 0;
    const rows = (ch >= MIN_MM && uh >= ch) ? Math.floor((uh + gap) / (ch + gap)) : 0;
    return { pw, ph, rotated, cols, rows, per: cols * rows };
  };

  let best = tryOri(base.w, base.h, false);
  if (state.orient === 'landscape') {
    best = tryOri(base.h, base.w, true);
  } else if (state.orient === 'auto') {
    const alt = tryOri(base.h, base.w, true);
    if (alt.per > best.per) best = alt;
  }

  let { cols, rows, per } = best;
  const tooMany = per > MAX_PER_PAGE;
  if (tooMany) { cols = 0; rows = 0; per = 0; }

  const gridW = cols ? cols * cw + (cols - 1) * gap : 0;
  const gridH = rows ? rows * ch + (rows - 1) * gap : 0;

  return {
    ...best, cols, rows, per, tooMany,
    margin, gap, cw, ch, total,
    pages: per > 0 ? Math.max(1, Math.ceil(total / per)) : 1,
    gridW, gridH,
    usableW: best.pw - 2 * margin,
    usableH: best.ph - 2 * margin,
    x0: (best.pw - gridW) / 2,
    y0: (best.ph - gridH) / 2,
  };
}

function buildSlots() {
  const out = [];
  for (const it of state.items) for (let i = 0; i < it.copies; i++) out.push(it);
  return out;
}

/* Ajustement effectif d'une image : son choix propre, sinon le réglage global. */
function fitFor(item) {
  return item.fit || state.fit;
}

/* Rotation totale en degrés : quart de tour automatique (mode « image entière »)
   + rotation manuelle propre à l'image (item.rot = 0 | 90 | 180 | 270). */
function rotationFor(item, L) {
  let auto = 0;
  if (state.autoRotate && fitFor(item) === 'contain' && item.w && item.h) {
    const s0 = Math.min(L.cw / item.w, L.ch / item.h);
    const s1 = Math.min(L.cw / item.h, L.ch / item.w);
    if (s1 > s0 * 1.02) auto = 90;
  }
  return (auto + (item.rot || 0)) % 360;
}

function buildRuler(L) {
  const imperial = state.unit === 'in';
  const len = imperial ? 101.6 : 100;  // mm
  const H = 7;                          // mm
  const y0 = 0.5;
  let g = `<line x1="0" y1="${y0}" x2="${len}" y2="${y0}" stroke="#111" stroke-width="0.25" stroke-linecap="square"/>`;
  const tick = (x, l) => { g += `<line x1="${x.toFixed(3)}" y1="${y0}" x2="${x.toFixed(3)}" y2="${(y0 + l).toFixed(2)}" stroke="#111" stroke-width="0.18"/>`; };
  const label = (x, text, anchor) => {
    g += `<text x="${x.toFixed(3)}" y="6.35" font-family="system-ui, -apple-system, Segoe UI, Arial, sans-serif" font-size="2.1" fill="#111" text-anchor="${anchor}">${text}</text>`;
  };
  if (imperial) {
    for (let i = 0; i <= 16; i++) {           // tous les ¼ po
      const x = i * 6.35;
      tick(x, i % 4 === 0 ? 2.6 : (i % 2 === 0 ? 1.7 : 0.9));
    }
    label(0, '0', 'start');
    label(25.4, '1', 'middle');
    label(50.8, '2', 'middle');
    label(76.2, '3', 'middle');
    label(101.6, '4 po', 'end');
  } else {
    for (let i = 0; i <= 100; i++) {          // tous les mm
      const x = i;
      tick(x, i % 10 === 0 ? 2.6 : (i % 5 === 0 ? 1.7 : 0.9));
    }
    label(0, '0', 'start');
    label(50, '50', 'middle');
    label(100, '100 mm', 'end');
  }
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', len + 'mm');
  svg.setAttribute('height', H + 'mm');
  svg.setAttribute('viewBox', `0 0 ${len} ${H}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = `position:absolute;left:${(L.pw - len) / 2}mm;top:${L.ph - 7.5}mm;overflow:visible`;
  svg.innerHTML = g;
  return svg;
}

/* Construit une feuille (aperçu ou impression) en unités mm exactes. */
function buildSheet(L, pageIdx) {
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.style.width = L.pw + 'mm';
  sheet.style.height = L.ph + 'mm';

  const start = pageIdx * L.per;
  const count = Math.min(L.per, flat.length - start);

  for (let i = 0; i < count; i++) {
    const item = flat[start + i];
    const col = i % L.cols;
    const row = (i / L.cols) | 0;
    const x = L.x0 + col * (L.cw + L.gap);
    const y = L.y0 + row * (L.ch + L.gap);

    const cell = document.createElement('div');
    cell.className = 'cell';
    cell.style.cssText = `left:${x}mm;top:${y}mm;width:${L.cw}mm;height:${L.ch}mm`;

    const img = document.createElement('img');
    img.src = item.url;
    img.alt = item.name;
    img.draggable = false;
    img.decoding = 'sync';
    img.className = fitFor(item) === 'cover' ? 'fit-cover' : 'fit-contain';

    const angle = rotationFor(item, L);
    if (angle) {
      const swap = angle % 180 !== 0;   // 90° / 270° : le cadre tourne, largeur et hauteur s'échangent
      const box = document.createElement('div');
      box.className = 'rot';
      box.style.width = (swap ? L.ch : L.cw) + 'mm';
      box.style.height = (swap ? L.cw : L.ch) + 'mm';
      box.style.transform = `translate(-50%,-50%) rotate(${angle}deg)`;
      box.appendChild(img);
      cell.appendChild(box);
    } else {
      cell.appendChild(img);
    }

    if (state.cutLines) {
      const cut = document.createElement('i');
      cut.className = 'cutline';
      cell.appendChild(cut);
    }
    sheet.appendChild(cell);
  }

  if (state.ruler) sheet.appendChild(buildRuler(L));
  return sheet;
}

/* ────────────────────────── Rendu ────────────────────────── */
function render() {
  lastLayout = computeLayout();
  flat = buildSlots();

  if (state.page > lastLayout.pages - 1) state.page = Math.max(0, lastLayout.pages - 1);
  if (state.page < 0) state.page = 0;

  renderStats(lastLayout);
  renderAlert(lastLayout);
  renderPreview(lastLayout);
  renderPrint(lastLayout);
  applyPageStyle(lastLayout);
  saveSettings();
}

function renderStats(L) {
  const el = $('#stats');
  const pager = $('#pager');
  if (!L.total) {
    el.textContent = 'Ajoutez des images pour commencer.';
    pager.hidden = true;
    return;
  }
  if (!L.per) {
    el.innerHTML = '<b>Aucune image ne rentre</b> dans cette feuille avec ces réglages.';
    pager.hidden = true;
    return;
  }
  const orient = L.rotated ? 'paysage' : 'portrait';
  el.innerHTML =
    `<b>${L.per}</b> image${L.per > 1 ? 's' : ''} par feuille` +
    `<span class="sep">·</span>grille ${L.cols} × ${L.rows}` +
    `<span class="sep">·</span><b>${L.pages}</b> feuille${L.pages > 1 ? 's' : ''} (${orient})`;
  pager.hidden = L.pages < 2;
  $('#pgLabel').textContent = `${state.page + 1} / ${L.pages}`;
  $('#pgPrev').disabled = state.page === 0;
  $('#pgNext').disabled = state.page >= L.pages - 1;
}

function renderAlert(L) {
  const el = $('#alert');
  let msg = '';
  if (L.total && L.tooMany) {
    msg = 'Dimension trop petite : plus de ' + MAX_PER_PAGE + ' images par feuille. Agrandissez la dimension ou réduisez l\'espacement.';
  } else if (L.total && !L.per) {
    const u = UNIT_SUFFIX[state.unit];
    msg = `Une image de ${fmtField(L.cw)} × ${fmtField(L.ch)} ${u} dépasse la zone imprimable (${fmtField(L.usableW)} × ${fmtField(L.usableH)} ${u} max, marges comprises).`;
  } else if (L.cw < MIN_MM || L.ch < MIN_MM) {
    msg = `La dimension minimale est de ${fmtNum(toUnit(MIN_MM))} ${UNIT_SUFFIX[state.unit]}.`;
  }
  el.textContent = msg;
  el.hidden = !msg;
}

function renderPreview(L) {
  const stage = $('#stage');
  stage.innerHTML = '';
  const empty = $('#empty');
  empty.hidden = L.total > 0;

  if (!L.total || !L.per) { stage.style.transform = 'none'; $('#zoom').textContent = ''; return; }

  const sheet = buildSheet(L, state.page);
  sheet.classList.add('current');
  stage.appendChild(sheet);
  fitScale(L);
}

function renderPrint(L) {
  const root = $('#printRoot');
  if (!L.per || !flat.length) { root.innerHTML = ''; return; }
  const frag = document.createDocumentFragment();
  for (let p = 0; p < L.pages; p++) frag.appendChild(buildSheet(L, p));
  root.innerHTML = '';
  root.appendChild(frag);
}

function applyPageStyle(L) {
  let style = document.getElementById('pageStyle');
  if (!style) {
    style = document.createElement('style');
    style.id = 'pageStyle';
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${L.pw}mm ${L.ph}mm; margin: 0; }`;
}

function fitScale(L) {
  const wrap = $('#stageWrap');
  const availW = wrap.clientWidth - 28;
  const availH = wrap.clientHeight - 28;
  if (availW <= 0 || availH <= 0) return;
  const scale = Math.min(availW / (L.pw * PX_PER_MM), availH / (L.ph * PX_PER_MM));
  $('#stage').style.transform = `scale(${scale})`;
  $('#zoom').textContent = `aperçu ${Math.round(scale * 100)} %`;
}

/* ────────────────────────── Liste des images ────────────────────────── */
const ROT_CW = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
const ROT_CCW = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>';

/* Rafraîchit une ligne (ajustement, rotation, vignette) sans reconstruire la liste. */
function updateItemRow(li, it) {
  const fit = fitFor(it);
  const seg = li.querySelector('.miniseg');
  seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.fit === fit)));
  seg.classList.toggle('override', !!it.fit);
  seg.title = it.fit ? 'Ajustement propre à cette image' : 'Suit le réglage global';
  const thumb = li.querySelector('.thumb');
  if (thumb) thumb.style.transform = `rotate(${it.rot || 0}deg)`;
  const badge = li.querySelector('.rotpos');
  badge.textContent = `${it.rot || 0}°`;
  badge.classList.toggle('on', !!it.rot);
  badge.disabled = !it.rot;
  badge.title = it.rot ? 'Cliquer pour remettre la rotation à 0°' : 'Aucune rotation manuelle';
}

function renderItems() {
  const list = U.itemList;
  list.innerHTML = '';
  const n = state.items.length;
  list.hidden = n === 0;
  U.btnClear.hidden = n === 0;
  if (U.itemsHint) U.itemsHint.hidden = n === 0;
  U.imgCount.textContent = String(n);

  for (const it of state.items) {
    const li = document.createElement('li');
    li.className = 'item';
    li.draggable = true;
    li.dataset.id = String(it.id);

    const grip = document.createElement('span');
    grip.className = 'grip';
    grip.textContent = '⋮⋮';
    grip.setAttribute('aria-hidden', 'true');

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'thumb-wrap';
    const thumb = document.createElement('img');
    thumb.className = 'thumb';
    thumb.src = it.url;
    thumb.alt = '';
    thumbWrap.appendChild(thumb);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = it.name;
    name.title = it.name;
    const dims = document.createElement('div');
    dims.className = 'dims';
    dims.textContent = `${it.w} × ${it.h} px`;
    meta.append(name, dims);

    const copies = document.createElement('input');
    copies.className = 'copies';
    copies.type = 'number';
    copies.min = '1';
    copies.max = String(MAX_COPIES);
    copies.value = String(it.copies);
    copies.title = 'Nombre de copies';
    copies.setAttribute('aria-label', `Copies de ${it.name}`);
    copies.addEventListener('input', () => {
      const v = parseInt(copies.value, 10);
      it.copies = Number.isFinite(v) ? clamp(v, 1, MAX_COPIES) : 1;
      render();
    });
    copies.addEventListener('blur', () => { copies.value = String(it.copies); });
    copies.addEventListener('pointerdown', (e) => e.stopPropagation());

    const rm = document.createElement('button');
    rm.className = 'rm';
    rm.type = 'button';
    rm.textContent = '×';
    rm.title = 'Retirer';
    rm.setAttribute('aria-label', `Retirer ${it.name}`);
    rm.addEventListener('click', () => removeItem(it.id));

    /* Outils propres à cette image : ajustement + rotation */
    const tools = document.createElement('div');
    tools.className = 'tools';

    const seg = document.createElement('div');
    seg.className = 'miniseg';
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', `Ajustement de ${it.name}`);
    [['cover', 'Remplir'], ['contain', 'Entier']].forEach(([mode, label]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.fit = mode;
      b.textContent = label;
      b.title = mode === 'cover' ? 'Remplir la case (rogner le surplus)' : 'Image entière (sans rogner)';
      b.addEventListener('click', () => {
        it.fit = mode;
        updateItemRow(li, it);
        render();
      });
      seg.appendChild(b);
    });
    tools.appendChild(seg);

    const mkRot = (svg, delta, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tool';
      b.innerHTML = svg;
      b.title = label;
      b.setAttribute('aria-label', `${label} — ${it.name}`);
      b.addEventListener('click', () => {
        it.rot = (((it.rot || 0) + delta) % 360 + 360) % 360;
        updateItemRow(li, it);
        render();
      });
      return b;
    };
    tools.appendChild(mkRot(ROT_CCW, -90, 'Pivoter 90° vers la gauche'));
    tools.appendChild(mkRot(ROT_CW, 90, 'Pivoter 90° vers la droite'));

    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'rotpos';
    badge.addEventListener('click', () => { it.rot = 0; updateItemRow(li, it); render(); });
    tools.appendChild(badge);

    /* Évite qu'un clic sur un outil démarre le glisser-déposer de la ligne */
    tools.addEventListener('pointerdown', () => { li.draggable = false; });
    const restoreDrag = () => { li.draggable = true; };
    tools.addEventListener('pointerup', restoreDrag);
    tools.addEventListener('pointercancel', restoreDrag);
    tools.addEventListener('pointerleave', restoreDrag);

    li.addEventListener('dragstart', (e) => {
      dragId = it.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(it.id));
      // setTimeout plutôt que rAF (gelé dans un onglet caché)
      setTimeout(() => li.classList.add('dragging'), 0);
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('dragging');
      dragId = null;
      commitOrderFromDOM();
    });

    li.append(grip, thumbWrap, meta, copies, rm, tools);
    updateItemRow(li, it);
    list.appendChild(li);
  }
}

function getDragAfterElement(container, y) {
  const els = [...container.querySelectorAll('.item:not(.dragging)')];
  let closest = { offset: Number.NEGATIVE_INFINITY, el: null };
  for (const el of els) {
    const box = el.getBoundingClientRect();
    const offset = y - box.top - box.height / 2;
    if (offset < 0 && offset > closest.offset) closest = { offset, el };
  }
  return closest.el;
}

function commitOrderFromDOM() {
  const ids = [...U.itemList.querySelectorAll('.item')].map((el) => Number(el.dataset.id));
  if (!ids.length) return;
  const byId = new Map(state.items.map((it) => [it.id, it]));
  const next = ids.map((id) => byId.get(id)).filter(Boolean);
  if (next.length !== state.items.length) return;
  const changed = next.some((it, i) => it !== state.items[i]);
  if (changed) {
    state.items = next;
    render();
  }
}

/* ────────────────────────── Ajout / retrait ────────────────────────── */
const IMG_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i;

/* Dimensions naturelles d'une image. On écoute `load`/`error` plutôt que
   `img.decode()` : decode() ne se résout jamais dans un onglet en arrière-plan. */
function imageMeta(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => reject(new Error('load'));
    img.src = url;
  });
}

async function addFiles(fileList) {
  const all = [...fileList];
  if (!all.length) return;
  const files = all.filter((f) => (f.type && f.type.startsWith('image/')) || IMG_EXT.test(f.name));
  let skipped = all.length - files.length;

  if (!files.length) {
    toast('Aucune image reconnue dans ces fichiers.');
    return;
  }

  for (const f of files) {
    const url = URL.createObjectURL(f);
    try {
      const meta = await imageMeta(url);
      if (!meta.w || !meta.h) throw new Error('empty');
      state.items.push({
        id: ++uid,
        name: f.name.replace(/\.[^.]+$/, ''),
        url,
        w: meta.w,
        h: meta.h,
        copies: 1,
        fit: null,        // null = suit le réglage global
        rot: 0,           // rotation manuelle : 0 | 90 | 180 | 270
      });
    } catch (err) {
      URL.revokeObjectURL(url);
      skipped++;
    }
  }

  renderItems();
  render();
  if (skipped) toast(`${skipped} fichier${skipped > 1 ? 's' : ''} ignoré${skipped > 1 ? 's' : ''} (format non pris en charge).`);
}

function removeItem(id) {
  const i = state.items.findIndex((it) => it.id === id);
  if (i < 0) return;
  URL.revokeObjectURL(state.items[i].url);
  state.items.splice(i, 1);
  renderItems();
  render();
}

function clearItems() {
  for (const it of state.items) URL.revokeObjectURL(it.url);
  state.items = [];
  state.page = 0;
  renderItems();
  render();
}

/* ────────────────────────── Réglages : champs ────────────────────────── */
function syncFields() {
  U.fW.value = fmtField(state.cellW);
  U.fH.value = fmtField(state.cellH);
  U.fMargin.value = fmtField(state.margin);
  U.fGap.value = fmtField(state.gap);
  U.fUnit.value = state.unit;
  U.fFormat.value = state.pageFormat;
  document.querySelectorAll('.u-label').forEach((el) => { el.textContent = UNIT_SUFFIX[state.unit]; });
  U.cRotate.checked = state.autoRotate;
  U.cCut.checked = state.cutLines;
  U.cRuler.checked = state.ruler;
  document.querySelectorAll('#fitSeg button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.fit === state.fit));
  });
  document.querySelectorAll('#orientSeg button').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.orient === state.orient));
  });
  U.fitHint.textContent = (state.fit === 'cover'
    ? 'Défaut : l\'image remplit la case exacte, le surplus est rogné.'
    : 'Défaut : l\'image est réduite pour tenir entière dans la case (bandes blanches possibles).')
    + ' Chaque image peut être changée séparément dans la liste.';
  U.orientHint.textContent = state.orient === 'auto'
    ? 'Auto : garde l\'orientation qui rentre le plus d\'images.'
    : (state.orient === 'portrait' ? 'Feuille toujours en portrait.' : 'Feuille toujours en paysage.');
  markPreset();
}

function buildPresets() {
  const box = $('#presets');
  box.innerHTML = '';
  const suf = UNIT_SUFFIX[state.unit];
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.w = String(p.w);
    b.dataset.h = String(p.h);
    b.textContent = `${fmtNum(toUnit(p.w))} × ${fmtNum(toUnit(p.h))} ${suf}`;
    b.title = `Largeur ${fmtNum(toUnit(p.w))} ${suf} × hauteur ${fmtNum(toUnit(p.h))} ${suf}`;
    b.addEventListener('click', () => {
      state.cellW = p.w;
      state.cellH = p.h;
      syncFields();
      render();
    });
    box.appendChild(b);
  }
  markPreset();
}

function markPreset() {
  document.querySelectorAll('#presets .chip').forEach((b) => {
    const w = Number(b.dataset.w), h = Number(b.dataset.h);
    b.classList.toggle('on', Math.abs(w - state.cellW) < 0.01 && Math.abs(h - state.cellH) < 0.01);
  });
}

function bindField(input, key, { min = 0, max = Infinity, allowZero = true, reformatOnBlur = true } = {}) {
  input.addEventListener('input', () => {
    const n = parseNum(input.value);
    if (!Number.isFinite(n)) return;                     // frappe incomplète : on attend
    const mm = fromUnit(n);
    if (mm < min || mm > max) return;                     // hors bornes : on ignore
    if (!allowZero && mm === 0) return;
    state[key] = Math.round(mm * 1000) / 1000;            // évite les 76.19999999999999
    markPreset();
    render();
  });
  input.addEventListener('blur', () => {
    if (reformatOnBlur) input.value = fmtField(state[key]);
  });
}

/* ────────────────────────── Persistance ────────────────────────── */
function saveSettings() {
  try {
    const { items, page, ...rest } = state;
    localStorage.setItem(LS_KEY, JSON.stringify(rest));
  } catch (e) { /* stockage indisponible : on continue */ }
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    for (const k of Object.keys(DEFAULTS)) {
      if (data[k] !== undefined) state[k] = data[k];
    }
    // nettoyage défensif
    if (!FORMATS[state.pageFormat]) state.pageFormat = 'letter';
    if (!UNIT_MM[state.unit]) state.unit = 'mm';
    if (!['cover', 'contain'].includes(state.fit)) state.fit = 'cover';
    if (!['auto', 'portrait', 'landscape'].includes(state.orient)) {
      state.orient = data.autoOrient === false ? 'portrait' : 'auto';   // anciens réglages (autoOrient booléen)
    }
    delete state.autoOrient;
    state.cellW = clamp(Number(state.cellW) || DEFAULTS.cellW, MIN_MM, 2000);
    state.cellH = clamp(Number(state.cellH) || DEFAULTS.cellH, MIN_MM, 2000);
    state.margin = clamp(Number(state.margin) || 0, 0, 80);
    state.gap = clamp(Number(state.gap) || 0, 0, 80);
  } catch (e) { /* réglages illisibles : valeurs par défaut */ }
}

/* ────────────────────────── Impression ────────────────────────── */
function canPrint() {
  const L = computeLayout();
  return !!(L.per && flat.length);
}

function openPrintModal() {
  if (!canPrint()) {
    const L = computeLayout();
    if (!L.total) toast('Ajoutez d\'abord des images.');
    else toast('Aucune image ne rentre : vérifiez la dimension.');
    return;
  }
  if (state.hideModal) { doPrint(); return; }
  $('#modal').hidden = false;
  $('#modalGo').focus();
}

function closePrintModal() {
  $('#modal').hidden = true;
}

function doPrint() {
  if (!canPrint()) return;
  lastLayout = computeLayout();
  flat = buildSlots();
  renderPrint(lastLayout);
  applyPageStyle(lastLayout);
  // setTimeout plutôt que requestAnimationFrame : rAF est gelé dans un onglet caché
  setTimeout(() => window.print(), 50);
}

/* ────────────────────────── Liaison UI ────────────────────────── */
function bindUI() {
  U.itemList = $('#itemList');
  U.btnClear = $('#btnClear');
  U.imgCount = $('#imgCount');
  U.fW = $('#fW'); U.fH = $('#fH'); U.fUnit = $('#fUnit');
  U.fFormat = $('#fFormat'); U.fMargin = $('#fMargin'); U.fGap = $('#fGap');
  U.cRotate = $('#cRotate'); U.cCut = $('#cCut'); U.cRuler = $('#cRuler');
  U.fitHint = $('#fitHint');
  U.orientHint = $('#orientHint');
  U.itemsHint = $('#itemsHint');

  /* Dépôt / sélection de fichiers */
  const dz = $('#dropzone');
  const fi = $('#fileInput');
  dz.addEventListener('click', () => fi.click());
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); }
  });
  fi.addEventListener('change', () => {
    const picked = [...fi.files];   // copie avant de vider l'input (FileList est vivante)
    fi.value = '';
    addFiles(picked);
  });
  ['dragenter', 'dragover'].forEach((ev) => {
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('drag'); });
  });
  dz.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  // Empêcher le navigateur d'ouvrir une image déposée hors de la zone
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  // Coller une image depuis le presse-papiers
  window.addEventListener('paste', (e) => {
    const p = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (p.length) { e.preventDefault(); addFiles(p); }
  });

  U.btnClear.addEventListener('click', clearItems);

  /* Tri de la liste par glisser-déposer */
  U.itemList.addEventListener('dragover', (e) => {
    if (dragId === null) return;
    e.preventDefault();
    const dragging = U.itemList.querySelector('.item.dragging');
    if (!dragging) return;
    const after = getDragAfterElement(U.itemList, e.clientY);
    if (after == null) U.itemList.appendChild(dragging);
    else if (after !== dragging) U.itemList.insertBefore(dragging, after);
  });

  /* Champs numériques */
  bindField(U.fW, 'cellW', { min: MIN_MM, max: 1200 });
  bindField(U.fH, 'cellH', { min: MIN_MM, max: 1200 });
  bindField(U.fMargin, 'margin', { min: 0, max: 80 });
  bindField(U.fGap, 'gap', { min: 0, max: 80 });

  /* Unité : on convertit les valeurs affichées pour garder la même taille physique */
  U.fUnit.addEventListener('change', () => {
    state.unit = U.fUnit.value;
    buildPresets();
    syncFields();
    render();
  });

  U.fFormat.addEventListener('change', () => {
    state.pageFormat = U.fFormat.value;
    render();
  });

  /* Ajustement par défaut : s'applique à toutes les images (efface les exceptions) */
  document.querySelectorAll('#fitSeg button').forEach((b) => {
    b.addEventListener('click', () => {
      state.fit = b.dataset.fit;
      let cleared = 0;
      for (const it of state.items) if (it.fit) { it.fit = null; cleared++; }
      syncFields();
      if (cleared) renderItems();
      render();
    });
  });

  /* Orientation de la feuille : auto | portrait | paysage */
  document.querySelectorAll('#orientSeg button').forEach((b) => {
    b.addEventListener('click', () => {
      state.orient = b.dataset.orient;
      syncFields();
      render();
    });
  });

  /* Cases à cocher */
  U.cRotate.addEventListener('change', () => { state.autoRotate = U.cRotate.checked; render(); });
  U.cCut.addEventListener('change', () => { state.cutLines = U.cCut.checked; render(); });
  U.cRuler.addEventListener('change', () => { state.ruler = U.cRuler.checked; render(); });

  /* Pagination */
  $('#pgPrev').addEventListener('click', () => { state.page--; renderStats(lastLayout); renderPreview(lastLayout); });
  $('#pgNext').addEventListener('click', () => { state.page++; renderStats(lastLayout); renderPreview(lastLayout); });
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.key === 'ArrowLeft' && state.page > 0) { state.page--; renderStats(lastLayout); renderPreview(lastLayout); }
    if (e.key === 'ArrowRight' && state.page < lastLayout.pages - 1) { state.page++; renderStats(lastLayout); renderPreview(lastLayout); }
    if (e.key === 'Escape') { closePrintModal(); $('#help').hidden = true; }
  });

  /* Impression */
  $('#btnPrint').addEventListener('click', openPrintModal);
  $('#btnPrintTop').addEventListener('click', openPrintModal);
  $('#modalCancel').addEventListener('click', closePrintModal);
  $('#modalGo').addEventListener('click', () => {
    if ($('#noMoreModal').checked) { state.hideModal = true; saveSettings(); }
    closePrintModal();
    doPrint();
  });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closePrintModal(); });

  /* Aide */
  $('#btnHelp').addEventListener('click', () => { $('#help').hidden = false; $('#helpClose').focus(); });
  $('#helpClose').addEventListener('click', () => { $('#help').hidden = true; });
  $('#help').addEventListener('click', (e) => { if (e.target.id === 'help') $('#help').hidden = true; });

  /* Réinitialiser */
  $('#btnReset').addEventListener('click', () => {
    const keep = { items: state.items, page: state.page, hideModal: state.hideModal };
    state = { ...DEFAULTS, ...keep };
    buildPresets();
    syncFields();
    renderItems();
    render();
    toast('Réglages réinitialisés.');
  });

  /* Redimensionnement : on ne recalcule que l'échelle d'aperçu */
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (lastLayout) fitScale(lastLayout); }, 100);
  });

  /* Ctrl+P : s'assurer que les feuilles d'impression sont à jour */
  window.addEventListener('beforeprint', () => {
    if (lastLayout && flat.length) { renderPrint(lastLayout); applyPageStyle(lastLayout); }
  });
}

/* ────────────────────────── Démarrage ────────────────────────── */
function init() {
  loadSettings();
  bindUI();
  buildPresets();
  syncFields();
  renderItems();
  render();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);

/* Exposé pour les vérifications automatisées */
window.__planche = {
  get state() { return state; },
  get layout() { return computeLayout(); },
  computeLayout,
  addFiles,
  render,
};
