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
  confirmDelete: true,   // demander confirmation avant de retirer une image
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
const round3 = (v) => Math.round(v * 1000) / 1000;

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
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
}

/* ────────────────────────── Disposition ────────────────────────── */
/* Deux régimes cohabitent :
   - images « auto » : elles remplissent la grille calculée (colonnes × rangées) ;
   - images « libres » (item.pos) : posées à des coordonnées mm exactes sur une feuille
     donnée avec leur propre largeur/hauteur — elles ne consomment pas de case. */

function autoSlots() {
  const out = [];
  for (const it of state.items) if (!it.pos) for (let i = 0; i < it.copies; i++) out.push(it);
  return out;
}

/* Calcule la grille (portrait et paysage comparés selon le réglage d'orientation), garde
   la plus dense, centre la grille, puis borne les images libres à l'intérieur de la page. */
function computeLayout() {
  const base = FORMATS[state.pageFormat] || FORMATS.letter;
  const margin = state.ruler ? Math.max(state.margin, 8) : state.margin;
  const gap = Math.max(0, state.gap);
  const cw = state.cellW, ch = state.cellH;
  const autoCount = autoSlots().length;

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

  /* Images libres : bornées dans la page ; l'état est réécrit pour que les champs
     affichés montrent exactement ce qui sera imprimé. */
  const pinned = [];
  let pinnedPages = 0;
  for (const it of state.items) {
    const p = it.pos;
    if (!p) continue;
    const page = Math.max(0, p.page | 0);
    const w = clamp(p.w || cw || MIN_MM, MIN_MM, best.pw);
    const h = clamp(p.h || ch || MIN_MM, MIN_MM, best.ph);
    const pos = {
      ...p,                       // conserve auto / lock
      page,
      x: round3(clamp(p.x || 0, 0, best.pw - w)),
      y: round3(clamp(p.y || 0, 0, best.ph - h)),
      w: round3(w),
      h: round3(h),
    };
    it.pos = pos;
    pinned.push({ item: it, page, x: pos.x, y: pos.y, w: pos.w, h: pos.h });
    pinnedPages = Math.max(pinnedPages, page + 1);
  }

  const gridW = cols ? cols * cw + (cols - 1) * gap : 0;
  const gridH = rows ? rows * ch + (rows - 1) * gap : 0;
  const autoPages = (per > 0 && autoCount > 0) ? Math.ceil(autoCount / per) : 0;
  const pages = Math.max(1, autoPages, pinnedPages);

  return {
    ...best, cols, rows, per, tooMany, margin, gap, cw, ch,
    autoCount, pinned, pinnedCount: pinned.length,
    total: autoCount + pinned.length,
    pages, gridW, gridH,
    usableW: best.pw - 2 * margin,
    usableH: best.ph - 2 * margin,
    x0: (best.pw - gridW) / 2,
    y0: (best.ph - gridH) / 2,
  };
}

/* Ajustement effectif d'une image : son choix propre, sinon le réglage global. */
function fitFor(item) {
  return item.fit || state.fit;
}

/* Rotation totale en degrés : quart de tour automatique (mode « image entière »)
   + rotation manuelle propre à l'image (item.rot = 0 | 90 | 180 | 270). */
function rotationFor(item, cw, ch) {
  let auto = 0;
  if (state.autoRotate && fitFor(item) === 'contain' && item.w && item.h) {
    const s0 = Math.min(cw / item.w, ch / item.h);
    const s1 = Math.min(cw / item.h, ch / item.w);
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

/* Remplit une case : image + ajustement + rotation + trait de coupe (dimensions en mm).
   Utilisé à la construction et pendant le redimensionnement à la souris. */
function fillCell(cell, item, w, h) {
  cell.innerHTML = '';
  const img = document.createElement('img');
  img.src = item.url;
  img.alt = item.name;
  img.draggable = false;
  img.decoding = 'sync';
  img.className = fitFor(item) === 'cover' ? 'fit-cover' : 'fit-contain';

  const angle = rotationFor(item, w, h);
  if (angle) {
    const swap = angle % 180 !== 0;   // 90° / 270° : le cadre tourne, largeur et hauteur s'échangent
    const box = document.createElement('div');
    box.className = 'rot';
    box.style.width = (swap ? h : w) + 'mm';
    box.style.height = (swap ? w : h) + 'mm';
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
}

function buildCell(item, x, y, w, h, pinned) {
  const cell = document.createElement('div');
  cell.className = 'cell';
  cell.dataset.id = String(item.id);
  if (pinned) cell.dataset.pinned = '1';
  cell.style.cssText = `left:${x}mm;top:${y}mm;width:${w}mm;height:${h}mm`;
  fillCell(cell, item, w, h);
  return cell;
}

/* Construit une feuille (aperçu ou impression) en unités mm exactes. */
function buildSheet(L, pageIdx) {
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.style.width = L.pw + 'mm';
  sheet.style.height = L.ph + 'mm';

  if (L.per > 0) {
    const start = pageIdx * L.per;
    const count = Math.max(0, Math.min(L.per, flat.length - start));
    for (let i = 0; i < count; i++) {
      const item = flat[start + i];
      const col = i % L.cols;
      const row = (i / L.cols) | 0;
      sheet.appendChild(buildCell(item,
        L.x0 + col * (L.cw + L.gap),
        L.y0 + row * (L.ch + L.gap),
        L.cw, L.ch, false));
    }
  }
  for (const p of L.pinned) {
    if (p.page === pageIdx) sheet.appendChild(buildCell(p.item, p.x, p.y, p.w, p.h, true));
  }

  if (state.ruler) sheet.appendChild(buildRuler(L));
  return sheet;
}

/* ────────────────────────── Rendu ────────────────────────── */
function render() {
  flat = autoSlots();
  lastLayout = computeLayout();

  if (state.selected != null && !state.items.some((it) => it.id === state.selected)) state.selected = null;
  if (state.page > lastLayout.pages - 1) state.page = Math.max(0, lastLayout.pages - 1);
  if (state.page < 0) state.page = 0;

  renderStats(lastLayout);
  renderAlert(lastLayout);
  syncFreeTools(lastLayout);     // avant l'aperçu : la barre change la hauteur disponible
  renderPreview(lastLayout);
  renderPrint(lastLayout);
  applyPageStyle(lastLayout);
  markSelectedRow();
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
  if (L.autoCount > 0 && !L.per) {
    el.innerHTML = '<b>Aucune image ne rentre</b> dans cette feuille avec ces réglages.';
    pager.hidden = true;
    return;
  }
  const orient = L.rotated ? 'paysage' : 'portrait';
  const parts = [];
  if (L.per) parts.push(`<b>${L.per}</b> image${L.per > 1 ? 's' : ''} par feuille`);
  if (L.per) parts.push(`grille ${L.cols} × ${L.rows}`);
  if (L.pinnedCount) parts.push(`<b>${L.pinnedCount}</b> libre${L.pinnedCount > 1 ? 's' : ''}`);
  parts.push(`<b>${L.pages}</b> feuille${L.pages > 1 ? 's' : ''} (${orient})`);
  el.innerHTML = parts.join('<span class="sep">·</span>');
  pager.hidden = L.pages < 2;
  $('#pgLabel').textContent = `${state.page + 1} / ${L.pages}`;
  $('#pgPrev').disabled = state.page === 0;
  $('#pgNext').disabled = state.page >= L.pages - 1;
}

function renderAlert(L) {
  const el = $('#alert');
  let msg = '';
  if (L.autoCount && L.tooMany) {
    msg = 'Dimension trop petite : plus de ' + MAX_PER_PAGE + ' images par feuille. Agrandissez la dimension ou réduisez l\'espacement.';
  } else if (L.autoCount && !L.per) {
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

  if (!L.total || !(L.per || L.pinnedCount)) { stage.style.transform = 'none'; $('#zoom').textContent = ''; return; }

  const sheet = buildSheet(L, state.page);
  sheet.classList.add('current');
  stage.appendChild(sheet);
  applySelection(sheet);
  fitScale(L);
}

function renderPrint(L) {
  const root = $('#printRoot');
  if (!L.total || !(L.per || L.pinnedCount)) { root.innerHTML = ''; return; }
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

/* ────────────────────────── Placement libre ────────────────────────── */
/* Une image « libre » porte item.pos = { page, x, y, w, h } en mm. On la déplace en la
   glissant dans l'aperçu et on la redimensionne par ses 8 poignées (Maj = garder les
   proportions). La barre au-dessus de l'aperçu donne les valeurs exactes X/Y/L/H. */

function markSelectedRow() {
  document.querySelectorAll('#itemList .item').forEach((li) => {
    li.classList.toggle('selected', Number(li.dataset.id) === state.selected);
  });
}

function refreshSelection() {
  if (lastLayout) {
    syncFreeTools(lastLayout);   // la barre peut apparaître/disparaître : avant l'aperçu
    renderPreview(lastLayout);
  }
  markSelectedRow();
}

function selectItem(id) {
  state.selected = id;
  refreshSelection();
}

/* Contour + 8 poignées autour de la case sélectionnée (aperçu seulement). */
function applySelection(sheet) {
  if (state.selected == null) return;
  const cell = sheet.querySelector(`.cell[data-id="${state.selected}"]`);
  if (!cell) return;
  cell.classList.add('sel');
  const box = document.createElement('div');
  box.className = 'selbox';
  box.style.cssText = `left:${cell.style.left};top:${cell.style.top};width:${cell.style.width};height:${cell.style.height}`;
  for (const c of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
    const hd = document.createElement('span');
    hd.className = 'handle h-' + c;
    hd.dataset.corner = c;
    box.appendChild(hd);
  }
  sheet.appendChild(box);
}

function syncFreeTools(L) {
  const bar = $('#freeTools');
  if (!bar) return;
  const it = L ? state.items.find((i) => i.id === state.selected) : null;
  if (!it) { bar.hidden = true; return; }
  bar.hidden = false;
  $('#ftName').textContent = it.name;
  const numeric = $('#ftNumeric');
  if (it.pos) {
    numeric.hidden = false;
    $('#ftUnpin').hidden = false;
    $('#ftNote').textContent = '';
    $('#ftX').value = fmtField(it.pos.x);
    $('#ftY').value = fmtField(it.pos.y);
    $('#ftW').value = fmtField(it.pos.w);
    $('#ftH').value = fmtField(it.pos.h);
  } else {
    numeric.hidden = true;
    $('#ftUnpin').hidden = true;
    $('#ftNote').textContent = 'En grille — glisse-la dans l\'aperçu pour la déplacer librement, ou tire une poignée pour la redimensionner.';
  }
}

function syncFreeToolsLive(g) {
  const bar = $('#freeTools');
  if (!bar || bar.hidden) return;
  if ($('#ftNumeric').hidden) return;
  $('#ftX').value = fmtField(g.x);
  $('#ftY').value = fmtField(g.y);
  $('#ftW').value = fmtField(g.w);
  $('#ftH').value = fmtField(g.h);
}

/* Valeurs exactes tapées dans la barre. */
function applyFreeFields() {
  const it = state.items.find((i) => i.id === state.selected);
  const L = lastLayout;
  if (!it || !it.pos || !L) return;
  const val = (sel, fallback) => { const v = parseNum($(sel).value); return Number.isFinite(v) ? fromUnit(v) : fallback; };
  const w = clamp(val('#ftW', it.pos.w), MIN_MM, L.pw);
  const h = clamp(val('#ftH', it.pos.h), MIN_MM, L.ph);
  const x = clamp(val('#ftX', it.pos.x), 0, L.pw - w);
  const y = clamp(val('#ftY', it.pos.y), 0, L.ph - h);
  if (round3(w) === it.pos.w && round3(h) === it.pos.h && round3(x) === it.pos.x && round3(y) === it.pos.y) return;
  pushUndo();
  it.pos = { page: it.pos.page, x: round3(x), y: round3(y), w: round3(w), h: round3(h), lock: true };
  render();
}

/* Bascule grille ↔ libre (bouton de la ligne). */
function togglePin(it) {
  if (it.pos) {
    pushUndo();
    it.pos = null;
    renderItems();
    render();
    autoRepack();          // les autres images alignées se replacent autour
    return;
  }
  pushUndo();
  const L = lastLayout || computeLayout();
  const idx = flat.indexOf(it);
  let pos;
  if (idx >= 0 && L.per > 0) {
    const page = Math.floor(idx / L.per);
    const i = idx % L.per;
    pos = {
      page,
      x: L.x0 + (i % L.cols) * (L.cw + L.gap),
      y: L.y0 + ((i / L.cols) | 0) * (L.ch + L.gap),
      w: L.cw, h: L.ch,
    };
  } else {
    const w = Math.min(L.cw || 50, L.pw), h = Math.min(L.ch || 50, L.ph);
    pos = { page: state.page, x: (L.pw - w) / 2, y: (L.ph - h) / 2, w, h };
  }
  it.pos = { page: pos.page, x: round3(pos.x), y: round3(pos.y), w: round3(pos.w), h: round3(pos.h), lock: true };
  if (it.copies > 1) it.copies = 1;
  state.selected = it.id;
  if (pos.page !== state.page) state.page = pos.page;
  renderItems();
  render();
  toast('Image libre : glisse-la dans l\'aperçu pour la déplacer, tire une poignée pour la redimensionner.');
}

/* Aimante une position aux bords utiles (page, marges, centre, autres images libres). */
function snapAxis(v, size, L, selfId, page, axis) {
  const pageSize = axis === 'x' ? L.pw : L.ph;
  const cands = [0, pageSize - size, L.margin, pageSize - L.margin, (pageSize - size) / 2];
  for (const p of L.pinned) {
    if (p.item.id === selfId || p.page !== page) continue;
    const pv = axis === 'x' ? p.x : p.y;
    const ps = axis === 'x' ? p.w : p.h;
    cands.push(pv, pv + ps - size, pv + ps / 2 - size / 2, pv - size);
  }
  let best = v, bestD = 2;            // tolérance : 2 mm
  for (const c of cands) {
    const d = Math.abs(c - v);
    if (d < bestD) { bestD = d; best = c; }
  }
  return clamp(best, 0, Math.max(0, pageSize - size));
}

/* Nouveau rectangle après le glissement d'une poignée. */
function resizeRect(orig, corner, dx, dy, keepRatio, L) {
  const east = corner.includes('e'), west = corner.includes('w');
  const south = corner.includes('s'), north = corner.includes('n');
  let x = orig.x, y = orig.y, w = orig.w, h = orig.h;
  if (east) w = orig.w + dx;
  if (west) w = orig.w - dx;
  if (south) h = orig.h + dy;
  if (north) h = orig.h - dy;

  if (keepRatio && (east || west) && (south || north)) {
    const ratio = orig.w / orig.h;
    if (w / orig.w > h / orig.h) h = w / ratio; else w = h * ratio;
  }
  w = Math.max(MIN_MM, w);
  h = Math.max(MIN_MM, h);
  if (west) x = orig.x + orig.w - w;
  if (north) y = orig.y + orig.h - h;

  if (x < 0) { w += x; x = 0; }
  if (y < 0) { h += y; y = 0; }
  if (x + w > L.pw) w = L.pw - x;
  if (y + h > L.ph) h = L.ph - y;
  w = Math.max(MIN_MM, w);
  h = Math.max(MIN_MM, h);
  x = clamp(x, 0, L.pw - w);
  y = clamp(y, 0, L.ph - h);
  return { x, y, w, h };
}

let dragState = null;

function updateCellLive(s, g) {
  const el = s.cellEl;
  el.style.left = g.x + 'mm';
  el.style.top = g.y + 'mm';
  el.style.width = g.w + 'mm';
  el.style.height = g.h + 'mm';
  const ang = rotationFor(s.item, g.w, g.h);
  if (ang !== s.angle) {             // la rotation auto a changé : on reconstruit l'intérieur
    s.angle = ang;
    fillCell(el, s.item, g.w, g.h);
    return;
  }
  const box = el.querySelector('.rot');
  if (box) {
    const swap = ang % 180 !== 0;
    box.style.width = (swap ? g.h : g.w) + 'mm';
    box.style.height = (swap ? g.w : g.h) + 'mm';
  }
}

function onStagePointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const stage = U.stage;
  const sheetEl = stage.querySelector('.sheet.current');
  if (!sheetEl || !lastLayout) return;

  const handle = e.target.closest('.handle');
  const cell = e.target.closest('.cell');
  if (!handle && !cell) { selectItem(null); return; }

  const id = handle ? state.selected : Number(cell.dataset.id);
  const item = state.items.find((it) => it.id === id);
  if (!item) return;
  const cellEl = cell || sheetEl.querySelector(`.cell[data-id="${id}"]`);
  if (!cellEl) return;

  const sr = sheetEl.getBoundingClientRect();
  const k = sr.width / lastLayout.pw;                 // px d'écran par mm
  const mmx = (e.clientX - sr.left) / k;
  const mmy = (e.clientY - sr.top) / k;

  let orig;
  if (item.pos) orig = { ...item.pos };
  else {
    // image encore dans la grille : on part de la case réellement affichée
    const cr = cellEl.getBoundingClientRect();
    orig = { page: state.page, x: (cr.left - sr.left) / k, y: (cr.top - sr.top) / k, w: cr.width / k, h: cr.height / k };
  }

  sheetEl.querySelector('.selbox')?.remove();         // les poignées ne suivent pas le glissement
  dragState = {
    id, item, mode: handle ? 'resize' : 'move', corner: handle ? handle.dataset.corner : null,
    startX: mmx, startY: mmy, orig, cur: { x: orig.x, y: orig.y, w: orig.w, h: orig.h },
    wasPinned: !!item.pos, moved: false, cellEl, sheetEl,
    // repère figé pour tout le glissement : l'aperçu peut changer de taille (barre d'outils)
    srLeft: sr.left, srTop: sr.top, k,
    snap: snapshot(),   // pour Ctrl+Z si le geste déplace vraiment l'image
    angle: rotationFor(item, orig.w, orig.h),
  };
  cellEl.classList.add('dragging-cell');

  e.preventDefault();
  try { stage.setPointerCapture(e.pointerId); } catch (_) { /* pas grave */ }
}

function onStagePointerMove(e) {
  const s = dragState;
  if (!s || !lastLayout) return;
  const L = lastLayout;
  const k = s.k;
  const dx = (e.clientX - s.srLeft) / k - s.startX;
  const dy = (e.clientY - s.srTop) / k - s.startY;
  if (Math.abs(dx) > 0.25 || Math.abs(dy) > 0.25) s.moved = true;

  let g;
  if (s.mode === 'move') {
    let x = clamp(s.orig.x + dx, 0, L.pw - s.orig.w);
    let y = clamp(s.orig.y + dy, 0, L.ph - s.orig.h);
    x = Math.round(snapAxis(x, s.orig.w, L, s.id, s.orig.page, 'x') * 2) / 2;   // pas de 0,5 mm
    y = Math.round(snapAxis(y, s.orig.h, L, s.id, s.orig.page, 'y') * 2) / 2;
    g = { x: clamp(x, 0, L.pw - s.orig.w), y: clamp(y, 0, L.ph - s.orig.h), w: s.orig.w, h: s.orig.h };
  } else {
    g = resizeRect(s.orig, s.corner, dx, dy, e.shiftKey, L);
  }
  s.cur = g;
  updateCellLive(s, g);
  syncFreeToolsLive(g);
}

function onStagePointerUp(e) {
  const s = dragState;
  if (!s) return;
  dragState = null;
  try { U.stage.releasePointerCapture(e.pointerId); } catch (_) { /* pas grave */ }
  s.cellEl.classList.remove('dragging-cell');

  if (!s.moved) {                    // simple clic : sélection seulement
    state.selected = s.id;
    refreshSelection();
    return;
  }

  const item = s.item;
  let copiesChanged = false;
  if (!item.pos && item.copies > 1) { item.copies = 1; copiesChanged = true; }
  pushUndo(s.snap);
  item.pos = { page: s.orig.page, x: round3(s.cur.x), y: round3(s.cur.y), w: round3(s.cur.w), h: round3(s.cur.h), lock: true };
  state.selected = s.id;
  if (!s.wasPinned || copiesChanged) renderItems();
  render();
  if (!s.wasPinned) toast('Image libre : glisse-la pour la déplacer, tire ses poignées pour la redimensionner (Maj = proportions).');
}

/* ────────────────────────── Copier / coller / supprimer / annuler ────────────────────────── */
/* Raccourcis (rien de sélectionné = navigation de page) :
   Suppr / Retour arrière → retire l'image sélectionnée ; Ctrl+C → copie ; Ctrl+X → coupe ;
   Ctrl+V → colle une copie (décalée de 5 mm, en cascade) ; Ctrl+D → duplique la ligne ;
   Ctrl+Z → annule la dernière suppression / collage / duplication / pose ;
   flèches → déplace de 0,5 mm (Maj = 5 mm) ; Échap → désélectionne. */

let clip = null;        // image copiée : { name, url, w, h, fit, rot, pos, n }
const undoStack = [];   // états précédents (items + sélection + page)
const UNDO_MAX = 40;

function snapshot() {
  return {
    page: state.page,
    selected: state.selected,
    items: state.items.map((it) => ({ ...it, pos: it.pos ? { ...it.pos } : null })),
  };
}

function pushUndo(snap) {
  undoStack.push(snap || snapshot());
  if (undoStack.length > UNDO_MAX) undoStack.shift();
}

function undo() {
  const s = undoStack.pop();
  if (!s) { toast('Rien à annuler.'); return; }
  state.items = s.items;
  state.page = s.page;
  state.selected = s.selected;
  renderItems();
  render();
  toast('Annulé.');
}

/* Rectangle décalé de d mm, ramené à l'intérieur de la feuille (bascule de l'autre côté si ça dépasse). */
function offsetPos(pos, d) {
  const L = lastLayout || computeLayout();
  const w = Math.min(pos.w, L.pw), h = Math.min(pos.h, L.ph);
  let x = pos.x + d, y = pos.y + d;
  if (x > L.pw - w) x = pos.x - d;
  if (y > L.ph - h) y = pos.y - d;
  return { page: Math.min(pos.page, Math.max(0, L.pages - 1)), x: round3(clamp(x, 0, L.pw - w)), y: round3(clamp(y, 0, L.ph - h)), w: round3(w), h: round3(h) };
}

const copyName = (n) => n.replace(/ \(copie\)$/, '') + ' (copie)';

function copyItem(id, quiet) {
  const it = state.items.find((i) => i.id === id);
  if (!it) return false;
  clip = { name: it.name, url: it.url, w: it.w, h: it.h, fit: it.fit, rot: it.rot, pos: it.pos ? { ...it.pos } : null, n: 0 };
  // met aussi le nom dans le presse-papiers du système : un collage de fichier venu d'ailleurs
  // (image copiée dans un autre logiciel) reste ainsi reconnaissable.
  try { navigator.clipboard?.writeText(it.name).catch(() => {}); } catch (_) { /* pas grave */ }
  if (!quiet) toast(`« ${it.name} » copiée — Ctrl+V pour la coller.`);
  return true;
}

function pasteClip() {
  if (!clip) { toast('Rien à coller : copie d\'abord une image (Ctrl+C).'); return; }
  pushUndo();
  clip.n++;
  const copy = {
    id: ++uid, name: copyName(clip.name), url: clip.url, w: clip.w, h: clip.h,
    copies: 1, fit: clip.fit, rot: clip.rot, pos: null,
  };
  if (clip.pos) copy.pos = { ...offsetPos(clip.pos, 5 * clip.n), ...(clip.pos.auto ? { auto: true } : { lock: true }) };
  state.items.push(copy);
  state.selected = copy.id;
  if (copy.pos) state.page = copy.pos.page;
  renderItems();
  render();
  autoRepack();
  toast(`Collée${copy.pos ? ` (à côté de l'originale)` : ' dans la grille'} — Ctrl+Z pour annuler.`);
}

function cutItem(id) {
  if (!copyItem(id, true)) return;
  const it = state.items.find((i) => i.id === id);
  const name = it.name;
  removeItem(id, true);
  toast(`« ${name} » coupée — Ctrl+V pour la coller ici.`);
}

function duplicateItem(id) {
  const idx = state.items.findIndex((i) => i.id === id);
  if (idx < 0) return;
  const src = state.items[idx];
  pushUndo();
  const copy = { ...src, id: ++uid, name: copyName(src.name), pos: src.pos ? { ...offsetPos(src.pos, 5), ...(src.pos.auto ? { auto: true } : { lock: true }) } : null };
  state.items.splice(idx + 1, 0, copy);
  state.selected = copy.id;
  if (copy.pos) state.page = copy.pos.page;
  renderItems();
  render();
  autoRepack();
  toast(`« ${src.name} » dupliquée — Ctrl+Z pour annuler.`);
}

/* Déplacement au clavier de l'image sélectionnée (0,5 mm ; Maj = 5 mm). */
let lastNudge = { id: null, t: 0 };
function nudgeSelected(dx, dy) {
  const it = state.items.find((i) => i.id === state.selected);
  if (!it || !it.pos || !lastLayout) return false;
  const L = lastLayout;
  const now = Date.now();
  if (lastNudge.id !== it.id || now - lastNudge.t > 1200) pushUndo();   // une seule étape par rafale
  lastNudge = { id: it.id, t: now };
  it.pos = {
    ...it.pos,
    x: round3(clamp(it.pos.x + dx, 0, L.pw - it.pos.w)),
    y: round3(clamp(it.pos.y + dy, 0, L.ph - it.pos.h)),
    lock: true,         // déplacée à la main : elle ne sera plus réalignée automatiquement
    auto: false,
  };
  render();
  return true;
}

/* ────────────────────────── Confirmation avant de retirer ────────────────────────── */
/* Modale stylée (pas de boîte système) ; « Ne plus demander » est mémorisé dans les réglages. */

let confirmAction = null;

function askConfirm({ title, text, ok, onOk }) {
  confirmAction = onOk;
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  $('#confirmOk').textContent = ok;
  $('#confirmNever').checked = !state.confirmDelete;
  $('#confirm').hidden = false;
  $('#confirmCancel').focus();
}

function closeConfirm(run) {
  const cb = confirmAction;
  confirmAction = null;
  $('#confirm').hidden = true;
  if (run && cb) cb();
}

function requestRemove(id) {
  const it = state.items.find((i) => i.id === id);
  if (!it) return;
  if (!state.confirmDelete) { removeItem(id); return; }
  askConfirm({
    title: 'Retirer cette image ?',
    text: `« ${it.name} » sera retirée de la planche. Ctrl+Z permet de la remettre.`,
    ok: 'Retirer',
    onOk: () => removeItem(id),
  });
}

function requestClear() {
  const n = state.items.length;
  if (!n) return;
  if (!state.confirmDelete) { clearItems(); return; }
  askConfirm({
    title: 'Tout retirer ?',
    text: `${n} image${n > 1 ? 's' : ''} ser${n > 1 ? 'ont' : 'a'} retirée${n > 1 ? 's' : ''} de la planche. Ctrl+Z permet de ${n > 1 ? 'les' : 'la'} remettre.`,
    ok: 'Tout retirer',
    onOk: () => clearItems(),
  });
}

/* ────────────────────────── Réorganisation automatique ────────────────────────── */
/* Range toutes les images — cases de la grille comme images libres, de tailles
   différentes — en mosaïque compacte : MaxRects « Best Short Side Fit » avec rotation
   permise, feuilles remplies une à une, plusieurs ordres essayés (aire, grand côté,
   hauteur, largeur, demi-périmètre) et les deux orientations comparées en mode Auto.
   Le bloc posé sur chaque feuille est centré. Les copies ×N deviennent des lignes
   séparées (une position par copie). */

function rectsIntersect(a, b) {
  return a.x < b.x + b.w - 1e-9 && a.x + a.w > b.x + 1e-9 && a.y < b.y + b.h - 1e-9 && a.y + a.h > b.y + 1e-9;
}

/* Retire R (déjà majoré de la gouttière) des rectangles libres et garde les morceaux. */
function carveFree(free, R) {
  for (let i = free.length - 1; i >= 0; i--) {
    const f = free[i];
    if (!rectsIntersect(R, f)) continue;
    free.splice(i, 1);
    if (R.x > f.x + 1e-9) free.push({ x: f.x, y: f.y, w: R.x - f.x, h: f.h });
    if (R.x + R.w < f.x + f.w - 1e-9) free.push({ x: R.x + R.w, y: f.y, w: f.x + f.w - R.x - R.w, h: f.h });
    if (R.y > f.y + 1e-9) free.push({ x: f.x, y: f.y, w: f.w, h: R.y - f.y });
    if (R.y + R.h < f.y + f.h - 1e-9) free.push({ x: f.x, y: R.y + R.h, w: f.w, h: f.y + f.h - R.y - R.h });
  }
  for (let i = free.length - 1; i >= 0; i--) {         // élague les libres contenus dans un autre
    const a = free[i];
    for (let j = 0; j < free.length; j++) {
      if (i === j) continue;
      const b = free[j];
      if (a.x >= b.x - 1e-9 && a.y >= b.y - 1e-9 && a.x + a.w <= b.x + b.w + 1e-9 && a.y + a.h <= b.y + b.h + 1e-9) { free.splice(i, 1); break; }
    }
  }
}

/* locks : rectangles déjà occupés sur la feuille (images verrouillées), en coordonnées locales. */
function maxRectsPack(units, W, H, gap, locks) {
  const g = gap;
  const free = [{ x: 0, y: 0, w: W + g, h: H + g }];   // conteneur majoré d'une gouttière
  for (const o of locks || []) carveFree(free, { x: o.x, y: o.y, w: o.w + g, h: o.h + g });
  const out = [];
  const rest = [];
  for (const u of units) {
    const uw = u.w + g, uh = u.h + g;
    let best = null;
    for (const f of free) {
      for (const rot of (u.square ? [false] : [false, true])) {
        const w = rot ? uh : uw, h = rot ? uw : uh;
        if (w > f.w + 1e-6 || h > f.h + 1e-6) continue;
        const lw = f.w - w, lh = f.h - h;
        const s1 = Math.min(lw, lh), s2 = Math.max(lw, lh);
        if (!best || s1 < best.s1 - 1e-9 || (Math.abs(s1 - best.s1) < 1e-9 && s2 < best.s2 - 1e-9)) best = { x: f.x, y: f.y, w, h, rot, s1, s2 };
      }
    }
    if (!best) { rest.push(u); continue; }
    carveFree(free, best);
    out.push({ u, x: best.x, y: best.y, w: best.rot ? u.h : u.w, h: best.rot ? u.w : u.h, rot: best.rot });
  }
  return { out, rest };
}

function packAll(units, W, H, gap, locksBy) {
  const lockPages = locksBy ? Math.max(...locksBy.keys()) + 1 : 0;
  const pages = [];
  let pool = units;
  for (let p = 0; p < lockPages; p++) {                // feuilles qui portent des images verrouillées
    const obs = locksBy.get(p) || [];
    const { out, rest } = maxRectsPack(pool, W, H, gap, obs);
    pages.push(out);
    pool = rest;
  }
  for (let guard = 0; pool.length && guard < 500; guard++) {
    const { out, rest } = maxRectsPack(pool, W, H, gap, null);
    pages.push(out);
    pool = rest;
    if (!out.length) break;
  }
  return { pages, left: pool };
}

function scorePack(res, W, H) {
  let ragged = 0, used = 0;
  for (const pg of res.pages) {
    let bw = 0, bh = 0, area = 0;
    for (const p of pg) { bw = Math.max(bw, p.x + p.w); bh = Math.max(bh, p.y + p.h); area += p.w * p.h; }
    ragged += bw * bh - area;
    used += area;
  }
  return { pages: res.pages.length, ragged, used, left: res.left.length, fill: res.pages.length ? used / (res.pages.length * W * H) : 0 };
}

function reorganize(opts = {}) {
  const silent = !!opts.silent;
  if (!state.items.length) { if (!silent) toast('Ajoutez d\'abord des images.'); return; }
  const fmt = FORMATS[state.pageFormat] || FORMATS.letter;
  const margin = state.ruler ? Math.max(state.margin, 8) : state.margin;
  const gap = Math.max(0, state.gap);

  if (!silent) pushUndo();

  /* Trois sortes d'images :
     - verrouillées (pos.lock) : déplacées ou redimensionnées à la main → elles ne bougent
       plus et servent d'obstacles sur leur feuille ;
     - alignées automatiquement (pos.auto) : replacées à chaque réorganisation ;
     - dans la grille (pas de pos) : prennent la taille de case, ×copies en lignes séparées. */
  const items = [];
  const units = [];
  const locksBy = new Map();
  for (const it of state.items) {
    if (it.pos && it.pos.lock) {
      items.push(it);
      const page = Math.max(0, it.pos.page | 0);
      if (!locksBy.has(page)) locksBy.set(page, []);
      locksBy.get(page).push({ x: it.pos.x - margin, y: it.pos.y - margin, w: it.pos.w, h: it.pos.h });
      continue;
    }
    if (it.pos) {
      items.push(it);
      units.push({ item: it, w: it.pos.w, h: it.pos.h, square: Math.abs(it.pos.w - it.pos.h) < 0.01 });
      continue;
    }
    const n = Math.max(1, it.copies | 0);
    if (!(state.cellW >= MIN_MM && state.cellH >= MIN_MM)) { items.push(it); continue; }   // case invalide : on n'y touche pas
    it.copies = 1;
    items.push(it);
    units.push({ item: it, w: state.cellW, h: state.cellH, square: Math.abs(state.cellW - state.cellH) < 0.01 });
    for (let k = 1; k < n; k++) {
      const clone = { ...it, id: ++uid, name: `${it.name} (${k + 1})`, pos: null, copies: 1 };
      items.push(clone);
      units.push({ item: clone, w: state.cellW, h: state.cellH, square: Math.abs(state.cellW - state.cellH) < 0.01 });
    }
  }
  state.items = items;
  if (!units.length) { renderItems(); render(); if (!silent) toast('Aucune image à réorganiser.'); return; }

  const orders = [
    (a, b) => b.w * b.h - a.w * a.h || b.h - a.h,
    (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h,
    (a, b) => b.h - a.h || b.w - a.w,
    (a, b) => b.w - a.w || b.h - a.h,
    (a, b) => (b.w + b.h) - (a.w + a.h) || b.w * b.h - a.w * a.h,
  ];
  const hasLocks = locksBy.size > 0;
  let orients;
  if (hasLocks) {                 // orientation figée : celle de la feuille qui porte les images verrouillées
    const L = computeLayout();
    const name = state.orient === 'auto' ? (L.rotated ? 'landscape' : 'portrait') : state.orient;
    orients = [[name, L.pw, L.ph]];
  } else {
    orients = state.orient === 'auto'
      ? [['portrait', fmt.w, fmt.h], ['landscape', fmt.h, fmt.w]]
      : [[state.orient, state.orient === 'portrait' ? fmt.w : fmt.h, state.orient === 'portrait' ? fmt.h : fmt.w]];
  }

  let best = null;
  for (const [name, pw, ph] of orients) {
    const W = pw - 2 * margin, H = ph - 2 * margin;
    if (W < MIN_MM || H < MIN_MM) continue;
    for (const cmp of orders) {
      const res = packAll(units.slice().sort(cmp), W, H, gap, hasLocks ? locksBy : null);
      const sc = scorePack(res, W, H);
      const better = !best
        || sc.left < best.sc.left
        || (sc.left === best.sc.left && sc.pages < best.sc.pages)
        || (sc.left === best.sc.left && sc.pages === best.sc.pages && sc.ragged < best.sc.ragged - 1e-6);
      if (better) best = { sc, res, orient: name, pw, ph, W, H };
    }
  }
  if (!best) {
    if (!silent) toast('Zone imprimable trop petite : augmentez le papier ou réduisez la marge.');
    renderItems(); render();
    return;
  }

  /* Application : chaque feuille est centrée (bloc utilisé au milieu de la zone imprimable),
     sauf quand elle porte déjà des images verrouillées (on ne déplace pas leur repère). */
  state.orient = best.orient;
  best.res.pages.forEach((pg, pi) => {
    let bw = 0, bh = 0;
    for (const p of pg) { bw = Math.max(bw, p.x + p.w); bh = Math.max(bh, p.y + p.h); }
    const pad = hasLocks && locksBy.has(pi);
    const dx = pad ? 0 : (best.W - bw) / 2, dy = pad ? 0 : (best.H - bh) / 2;
    for (const p of pg) {
      p.u.item.pos = {
        page: pi,
        x: round3(margin + p.x + dx),
        y: round3(margin + p.y + dy),
        w: round3(p.w),
        h: round3(p.h),
        auto: true,               // reste alignée automatiquement tant qu'on ne la déplace pas
      };
    }
  });

  if (!silent) state.page = 0;
  syncFields();
  renderItems();
  render();

  if (silent) return;
  const n = units.length - best.sc.left;
  const pct = Math.round(best.sc.fill * 100);
  let msg = `Réorganisé : ${n} image${n > 1 ? 's' : ''} sur ${best.sc.pages} feuille${best.sc.pages > 1 ? 's' : ''} (${best.orient === 'portrait' ? 'portrait' : 'paysage'}, ${pct} % de la surface) — Ctrl+Z annule.`;
  if (best.sc.left) msg += ` ${best.sc.left} trop grande${best.sc.left > 1 ? 's' : ''} : laissée${best.sc.left > 1 ? 's' : ''} telle${best.sc.left > 1 ? 's' : ''} quelle${best.sc.left > 1 ? 's' : ''}.`;
  if (hasLocks) msg += ` ${[...locksBy.values()].reduce((n2, a) => n2 + a.length, 0)} image(s) déplacée(s) à la main : laissée(s) en place.`;
  toast(msg);
}

/* Réalignement discret : dès qu'une image « auto » existe (après « Réorganiser »), ajouter,
   retirer ou changer la mise en page redistribue la planche automatiquement. Les images
   déplacées à la main (pos.lock) restent où elles sont. */
function autoRepack() {
  if (!state.items.some((it) => it.pos && it.pos.auto)) return;
  reorganize({ silent: true });
}

/* ────────────────────────── Liste des images ────────────────────────── */
const ROT_CW = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
const ROT_CCW = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>';
const PIN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/></svg>';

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
  const pin = li.querySelector('.pin');
  if (pin) {
    const p = !!it.pos;
    pin.setAttribute('aria-pressed', String(p));
    pin.classList.toggle('on', p);
    pin.title = p ? 'Placée librement — cliquer pour remettre dans la grille' : 'Placer librement sur la feuille';
    pin.setAttribute('aria-label', (p ? 'Remettre dans la grille — ' : 'Placer librement — ') + it.name);
  }
  const copiesEl = li.querySelector('.copies');
  if (copiesEl) {
    copiesEl.disabled = !!it.pos;
    copiesEl.title = it.pos ? 'Image libre : une seule copie' : 'Nombre de copies';
  }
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
    if (state.selected === it.id) li.classList.add('selected');
    li.addEventListener('click', (e) => {
      if (e.target.closest('button, input, textarea, .grip')) return;   // les outils gardent leur action
      selectItem(it.id);
    });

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
      autoRepack();
    });
    copies.addEventListener('blur', () => { copies.value = String(it.copies); });
    copies.addEventListener('pointerdown', (e) => e.stopPropagation());

    const rm = document.createElement('button');
    rm.className = 'rm';
    rm.type = 'button';
    rm.textContent = '×';
    rm.title = 'Retirer (Suppr)';
    rm.setAttribute('aria-label', `Retirer ${it.name}`);
    rm.addEventListener('click', () => requestRemove(it.id));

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

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'tool pin';
    pinBtn.innerHTML = PIN_SVG;
    pinBtn.addEventListener('click', () => togglePin(it));
    tools.appendChild(pinBtn);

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

  pushUndo();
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
        pos: null,        // null = dans la grille ; sinon { page, x, y, w, h } en mm
      });
    } catch (err) {
      URL.revokeObjectURL(url);
      skipped++;
    }
  }

  renderItems();
  render();
  autoRepack();
  if (skipped) toast(`${skipped} fichier${skipped > 1 ? 's' : ''} ignoré${skipped > 1 ? 's' : ''} (format non pris en charge).`);
}

function removeItem(id, quiet) {
  const i = state.items.findIndex((it) => it.id === id);
  if (i < 0) return;
  if (!quiet) pushUndo();
  const [gone] = state.items.splice(i, 1);
  // l'URL blob n'est pas révoquée : Ctrl+Z doit pouvoir remettre l'image
  renderItems();
  render();
  autoRepack();
  if (!quiet) toast(`« ${gone.name} » retirée — Ctrl+Z pour annuler.`);
}

function clearItems(silent) {
  if (!state.items.length) return;
  pushUndo();
  state.items = [];
  state.page = 0;
  renderItems();
  render();
  if (!silent) toast('Toutes les images retirées — Ctrl+Z pour annuler.');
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
  U.cConfirm.checked = state.confirmDelete;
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
    autoRepack();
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
  return !!((L.per > 0 && L.autoCount > 0) || L.pinnedCount > 0);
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
  flat = autoSlots();
  lastLayout = computeLayout();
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
  U.cRotate = $('#cRotate'); U.cCut = $('#cCut'); U.cRuler = $('#cRuler'); U.cConfirm = $('#cConfirm');
  U.fitHint = $('#fitHint');
  U.orientHint = $('#orientHint');
  U.itemsHint = $('#itemsHint');
  U.stage = $('#stage');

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
  // Coller : une image (fichier) venue d'un autre logiciel, sinon la copie interne (Ctrl+C)
  window.addEventListener('paste', (e) => {
    const el = e.target;
    if (el && el.matches && el.matches('input, textarea, [contenteditable="true"]')) return;
    const p = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (p.length) { e.preventDefault(); clip = null; addFiles(p); return; }
    if (clip) { e.preventDefault(); pasteClip(); }
  });

  U.btnClear.addEventListener('click', () => requestClear());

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
    autoRepack();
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
      autoRepack();
    });
  });

  /* Cases à cocher */
  U.cRotate.addEventListener('change', () => { state.autoRotate = U.cRotate.checked; render(); });
  U.cCut.addEventListener('change', () => { state.cutLines = U.cCut.checked; render(); });
  U.cRuler.addEventListener('change', () => { state.ruler = U.cRuler.checked; render(); });
  U.cConfirm.addEventListener('change', () => { state.confirmDelete = U.cConfirm.checked; saveSettings(); });

  /* Pagination */
  $('#pgPrev').addEventListener('click', () => { state.page--; renderStats(lastLayout); renderPreview(lastLayout); });
  $('#pgNext').addEventListener('click', () => { state.page++; renderStats(lastLayout); renderPreview(lastLayout); });

  /* Placement libre : glisser / redimensionner dans l'aperçu */
  U.stage.addEventListener('pointerdown', onStagePointerDown);
  U.stage.addEventListener('pointermove', onStagePointerMove);
  U.stage.addEventListener('pointerup', onStagePointerUp);
  U.stage.addEventListener('pointercancel', onStagePointerUp);

  ['#ftX', '#ftY', '#ftW', '#ftH'].forEach((sel) => {
    const el = $(sel);
    el.addEventListener('change', applyFreeFields);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } });
  });
  $('#ftUnpin').addEventListener('click', () => {
    const it = state.items.find((i) => i.id === state.selected);
    if (it && it.pos) togglePin(it);
  });
  window.addEventListener('keydown', (e) => {
    const el = e.target;
    const typing = el && el.matches && el.matches('input, select, textarea, [contenteditable="true"]');
    if (e.key === 'Escape') {
      if (!$('#confirm').hidden) { closeConfirm(false); return; }
      if (!$('#modal').hidden) { closePrintModal(); return; }
      if (!$('#help').hidden) { $('#help').hidden = true; return; }
      if (!typing && state.selected != null) selectItem(null);
      return;
    }
    if (e.key === 'Enter' && !$('#confirm').hidden) { e.preventDefault(); closeConfirm(true); return; }
    if (typing) return;
    if (!$('#modal').hidden || !$('#help').hidden || !$('#confirm').hidden) return;   // modale ouverte : pas de raccourcis

    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const it = state.selected != null ? state.items.find((i) => i.id === state.selected) : null;

    if (mod && k === 'z') { e.preventDefault(); undo(); return; }
    if (mod && k === 'c') { if (it) { e.preventDefault(); copyItem(it.id); } return; }
    if (mod && k === 'x') { if (it) { e.preventDefault(); cutItem(it.id); } return; }
    if (mod && k === 'd') { if (it) { e.preventDefault(); duplicateItem(it.id); } return; }
    if (mod && (k === 'v' || k === 'a' || k === 'p')) return;   // laissés au navigateur / à l'événement paste

    if (!mod && (k === 'delete' || k === 'backspace')) {
      if (it) { e.preventDefault(); requestRemove(it.id); }
      return;
    }

    const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    if (arrows[k]) {
      if (it && it.pos) {                     // image libre : on la déplace au clavier
        e.preventDefault();
        const s = e.shiftKey ? 5 : 0.5;
        nudgeSelected(arrows[k][0] * s, arrows[k][1] * s);
        return;
      }
      if (k === 'arrowleft' && state.page > 0) { state.page--; renderStats(lastLayout); renderPreview(lastLayout); }
      if (k === 'arrowright' && state.page < lastLayout.pages - 1) { state.page++; renderStats(lastLayout); renderPreview(lastLayout); }
    }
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

  /* Confirmation de retrait */
  $('#confirmOk').addEventListener('click', () => closeConfirm(true));
  $('#confirmCancel').addEventListener('click', () => closeConfirm(false));
  $('#confirm').addEventListener('click', (e) => { if (e.target.id === 'confirm') closeConfirm(false); });
  $('#confirmNever').addEventListener('change', (e) => { state.confirmDelete = !e.target.checked; syncFields(); saveSettings(); });

  /* Réorganisation automatique */
  $('#btnOrganize').addEventListener('click', reorganize);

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
    if (lastLayout && lastLayout.total) { renderPrint(lastLayout); applyPageStyle(lastLayout); }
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
