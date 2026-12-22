// Evaluated in the page as `(<this file>)`. Reports, per rule, up to CAP hits.
() => {
  const CAP = 12, out = {}, add = (k, v) => { (out[k] ||= []).length < CAP && out[k].push(v); out['n_' + k] = (out['n_' + k] || 0) + 1; };
  const vw = document.documentElement.clientWidth;
  const csCache = new Map(), cs = e => csCache.get(e) || (csCache.set(e, getComputedStyle(e)), csCache.get(e));
  const visible = e => {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    for (let n = e; n && n !== document.documentElement; n = n.parentElement) {
      const s = cs(n);
      if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0 || n.getAttribute('aria-hidden') === 'true' && n !== e || n.hasAttribute('inert')) return false;
      if (s.clip === 'rect(0px, 0px, 0px, 0px)' || s.clipPath === 'inset(50%)' || (s.position === 'absolute' && parseFloat(s.width) <= 1)) return false;
    }
    return !(r.right <= 0 || r.left >= vw + 2000);
  };
  const desc = e => {
    const cls = typeof e.className === 'string' ? e.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : '';
    const t = (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    return e.tagName.toLowerCase() + (cls ? '.' + cls : '') + (t ? ` "${t}"` : '');
  };
  // With an open modal, measure only the modal.
  const modals = [...document.querySelectorAll('dialog[open],[aria-modal="true"]')].filter(visible);
  const root = modals.at(-1) || document.body;
  const all = [...root.querySelectorAll('*')].filter(e => !e.closest('svg') && !e.closest('iframe') && visible(e));
  const ownText = e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());

  // 1. font mismatch among siblings / in a row
  const groups = new Map();
  for (const e of all) if (ownText(e) && !/^(H[1-6]|CODE|PRE|KBD|SMALL|SUP|SUB)$/.test(e.tagName)) {
    const key = e.parentElement;
    (groups.get(key) || (groups.set(key, []), groups.get(key))).push(e);
  }
  const rows = all.filter(e => { const s = cs(e); return (s.display.includes('flex') && s.flexDirection.startsWith('row')) || e.tagName === 'TR'; });
  const sig = e => cs(e).fontFamily.split(',')[0].replace(/"/g, '') + ' ' + cs(e).fontSize;
  for (const [p, els] of groups) {
    const fam = new Set(els.map(e => cs(e).fontFamily));
    const same = els.filter(e => e.tagName === els[0].tagName && e.className === els[0].className);
    if (fam.size > 1 || new Set(same.map(sig)).size > 1) add('font', desc(p) + ' :: ' + els.slice(0, 4).map(e => desc(e) + '=' + sig(e)).join(' | '));
  }
  const controlSel = 'button,a[href],input:not([type=hidden]),select,textarea,[role=button],[role=combobox],[role=switch],[role=tab]';
  const controls = all.filter(e => e.matches(controlSel) && !(e.tagName === 'A' && cs(e).display === 'inline'));
  const rowFam = new Map();
  for (const c of controls) rowFam.set(cs(c).fontFamily.split(',')[0], (rowFam.get(cs(c).fontFamily.split(',')[0]) || 0) + 1);
  if (rowFam.size > 1) {
    const main = [...rowFam].sort((a, b) => b[1] - a[1])[0][0];
    for (const c of controls) if (ownText(c) || c.tagName === 'INPUT' || c.tagName === 'SELECT') if (cs(c).fontFamily.split(',')[0] !== main) add('controlFont', desc(c) + ' = ' + cs(c).fontFamily.slice(0, 40));
  }
  for (const e of all) if (ownText(e) && /^(Times|serif|-webkit-standard)/i.test(cs(e).fontFamily)) add('serif', desc(e));

  // 2. spacing / overlap between controls; also control touching adjacent text
  const rects = controls.map(c => [c, c.getBoundingClientRect()]);
  const segmented = (a, b) => a.parentElement === b.parentElement && /tablist|radiogroup|group|menu|listbox/.test(a.parentElement.getAttribute('role') || '') ;
  for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
    const [a, r] = rects[i], [b, s] = rects[j];
    if (a.contains(b) || b.contains(a) || segmented(a, b)) continue;
    if (a.closest('nav,[role=menu],[role=listbox]') && b.closest('nav,[role=menu],[role=listbox]')) continue;
    const dx = Math.max(s.left - r.right, r.left - s.right), dy = Math.max(s.top - r.bottom, r.top - s.bottom);
    if (dx < 0 && dy < 0) add('overlap', desc(a) + ' X ' + desc(b) + ` ${Math.round(-dx)}x${Math.round(-dy)}px`);
    else if ((dy < 0 && dx < 8) || (dx < 0 && dy < 8)) add('tight', desc(a) + ' ~ ' + desc(b) + ` gap ${Math.round(Math.max(dx, dy))}`);
  }
  for (const c of controls) if (c.matches('button,select,input,textarea,[role=combobox],[role=switch]')) {
    const r = c.getBoundingClientRect();
    for (const sib of [c.previousElementSibling, c.nextElementSibling]) {
      if (!sib || sib.matches(controlSel) || !visible(sib) || !sib.innerText?.trim()) continue;
      const s = sib.getBoundingClientRect();
      const dx = Math.max(s.left - r.right, r.left - s.right), dy = Math.max(s.top - r.bottom, r.top - s.bottom);
      const d = dy < 0 ? dx : dx < 0 ? dy : 99;
      if (d < 4) add('touchesText', desc(c) + ' ~ ' + desc(sib) + ` gap ${Math.round(d)}`);
    }
  }

  // 3. browser-default controls + classes with no CSS rule
  for (const e of all) {
    const s = cs(e), t = e.tagName;
    if ((t === 'BUTTON' && s.borderStyle === 'outset') || (t === 'INPUT' && s.borderStyle === 'inset') ||
        (t === 'SELECT' && s.appearance !== 'none' && (s.borderRadius === '0px' || s.backgroundColor === 'rgb(255, 255, 255)' && parseFloat(s.height) < 24)) ||
        (t === 'INPUT' && /checkbox|radio|range|file|color|date|number/.test(e.type) && s.appearance !== 'none' && !(s.accentColor && s.accentColor !== 'auto')) ||
        (t === 'BUTTON' && s.backgroundColor === 'rgb(239, 239, 239)') ||
        (t === 'A' && s.color === 'rgb(0, 0, 238)'))
      add('native', desc(e) + (e.type ? ' type=' + e.type : ''));
  }
  const known = new Set();
  const walk = rules => { for (const r of rules) { if (r.selectorText) for (const m of r.selectorText.matchAll(/\.((?:\\.|[\w-])+)/g)) known.add(m[1].replace(/\\/g, '')); if (r.cssRules) walk(r.cssRules); } };
  for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch {} }
  const unk = new Map();
  for (const e of all) for (const c of e.classList) if (!known.has(c) && !/^(lucide|cm-|ͼ|is-|has-)/.test(c)) unk.set(c, (unk.get(c) || desc(e)));
  if (unk.size) out.noRule = [...unk].slice(0, 30).map(([c, d]) => c + ' <' + d.split(/[ .]/)[0] + '>');

  // 4. clipped / overflow / sideways scroll
  if (document.documentElement.scrollWidth > vw + 1) out.pageScrollX = document.documentElement.scrollWidth - vw;
  const scrolls = e => { for (let n = e.parentElement; n; n = n.parentElement) if (/(auto|scroll)/.test(cs(n).overflowX)) return true; return false; };
  for (const e of all) {
    const s = cs(e), r = e.getBoundingClientRect();
    if (ownText(e) && e.scrollWidth > e.clientWidth + 1 && s.overflowX !== 'visible' && !/(auto|scroll)/.test(s.overflowX))
      add('clipped', desc(e) + ` ${e.scrollWidth}>${e.clientWidth}` + (s.textOverflow === 'ellipsis' ? ' (ellipsis' + (e.title ? ', titled)' : ', no title)') : ''));
    else if (ownText(e) && s.display !== 'inline' && e.scrollHeight > e.clientHeight + 3 && s.overflowY === 'hidden') add('clipped', desc(e) + ' vertically');
    if (r.right > vw + 1 && !scrolls(e) && !scrolls(e.parentElement || e)) add('offRight', desc(e) + ` +${Math.round(r.right - vw)}px`);
    const p = e.parentElement;
    if (p && p !== document.body && s.position !== 'absolute' && s.position !== 'fixed' && cs(p).overflowX === 'visible' && cs(p).display !== 'inline') {
      const q = p.getBoundingClientRect();
      if (r.right > q.right + 2 || r.left < q.left - 2) add('escapesParent', desc(e) + ' out of ' + desc(p).slice(0, 50) + ` by ${Math.round(Math.max(r.right - q.right, q.left - r.left))}px`);
    }
  }

  // 5. heights / baselines in a row
  for (const row of rows) {
    const kids = [...row.children].flatMap(k => k.matches(controlSel) ? [k] : k.children.length === 1 && k.firstElementChild.matches(controlSel) ? [k.firstElementChild] : [])
      .filter(k => visible(k) && k.matches('button,input:not([type=checkbox]):not([type=radio]),select,[role=combobox],a[href]') && cs(k).display !== 'inline');
    if (kids.length < 2) continue;
    const rr = kids.map(k => k.getBoundingClientRect());
    const sameLine = rr.filter(x => Math.abs((x.top + x.bottom) / 2 - (rr[0].top + rr[0].bottom) / 2) < 14);
    if (sameLine.length < 2) continue;
    const h = sameLine.map(x => Math.round(x.height)), c = sameLine.map(x => Math.round((x.top + x.bottom) / 2));
    if (Math.max(...h) - Math.min(...h) > 2 || Math.max(...c) - Math.min(...c) > 2) add('rowAlign', kids.slice(0, 5).map((k, i) => desc(k) + ' h' + Math.round(rr[i].height) + '@' + Math.round((rr[i].top + rr[i].bottom) / 2)).join(' | '));
  }

  // 6. contrast + names
  const cvs = document.createElement('canvas'); cvs.width = cvs.height = 1;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  const rgba = c => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const bgOf = e => { const stack = []; for (let n = e; n; n = n.parentElement) { const s = cs(n); if (s.backgroundImage !== 'none') return null; const c = rgba(s.backgroundColor); if (c[3] > 0) stack.push(c); if (c[3] === 1) break; } let b = [255, 255, 255, 1]; for (const c of stack.reverse()) b = over(c, b); return b; };
  const lum = c => { const [r, g, b] = c.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  for (const e of all) if (ownText(e) && !e.closest(':disabled,[aria-disabled=true]')) {
    const bg = bgOf(e); if (!bg) continue;
    const s = cs(e), fg = over(rgba(s.color), bg), a = lum(fg), b = lum(bg);
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05), large = parseFloat(s.fontSize) >= 24 || parseFloat(s.fontSize) >= 18.66 && +s.fontWeight >= 700;
    if (ratio < (large ? 3 : 4.5)) add('contrast', desc(e) + ' ' + ratio.toFixed(2) + ' ' + s.color + ' on rgb(' + bg.slice(0, 3).map(Math.round) + ') ' + s.fontSize);
  }
  for (const c of controls) {
    const named = c.getAttribute('aria-label') || c.getAttribute('aria-labelledby') || c.title || c.innerText?.trim() || c.labels?.length ||
      c.querySelector('img[alt]:not([alt=""]),svg title,[aria-label]') || (c.tagName === 'INPUT' && /submit|button/.test(c.type) && c.value);
    if (!named) add('noName', desc(c) + (c.placeholder ? ' placeholder-only' : '') + ' ' + c.outerHTML.slice(0, 90));
  }
  out.meta = { url: location.pathname + location.search, vw, controls: controls.length, modal: modals.length, h1: [...document.querySelectorAll('h1')].map(h => h.innerText).join('|'), theme: document.documentElement.getAttribute('data-theme'), scheme: document.documentElement.getAttribute('data-color-scheme'), adminTheme: document.documentElement.getAttribute('data-admin-theme') };
  return out;
}
