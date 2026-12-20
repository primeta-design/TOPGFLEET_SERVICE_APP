'use strict';
// A small PDF writer for the reports the server makes by itself (the owner's monthly report): text, boxes, bars, a table. No dependencies.
// Standard Helvetica fonts only, so text is folded to plain ASCII (Cyrillic and accents are transliterated), like the PDFs the site makes in the browser.

const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const asc = s => String(s ?? '').replace(/•/g, '-').replace(/[‘’ʻʼ`]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/[А-Яа-яЁё]/g, c => { const l = c.toLowerCase(), r = CYR[l] || ''; return c === l ? r : r.charAt(0).toUpperCase() + r.slice(1); })
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e\xb7]/g, '?');   // \xb7 = the middle dot, which the PDF fonts (WinAnsi) have
const pe = s => asc(s).replace(/[\\()]/g, '\\$&');
const BARC = ['#6d5ae6', '#3b82f6', '#14b8a6', '#f59e0b', '#ec4899', '#22c55e', '#a855f7', '#ef4444'];

function PDFDoc(W0, H0) {
  const W = W0 || 595, H = H0 || 842, M = 40, pages = []; let cur = null, y = 0;
  const rgb = h => { h = String(h || '#000000').replace('#', ''); return [0, 2, 4].map(i => (parseInt(h.substr(i, 2), 16) / 255).toFixed(3)).join(' '); };
  const tw = (s, sz, b) => { let w = 0; for (const ch of asc(s)) w += /\d/.test(ch) ? 0.556 : /[A-Z]/.test(ch) ? 0.68 : ch === ' ' ? 0.278 : /[ilI.,:;'|!]/.test(ch) ? 0.26 : /[mwMW]/.test(ch) ? 0.8 : 0.52; return w * sz * (b ? 1.06 : 1); };
  const d = {
    W, H, M, get y() { return y; }, set y(v) { y = v; }, get pageCount() { return pages.length; },
    page() { cur = []; pages.push(cur); y = H - M; return d; },
    need(h) { if (!cur || y - h < M + 16) d.page(); },
    text(s, x, sz, o) { o = o || {}; let X = x; if (o.right) X = x - tw(s, sz, o.b); else if (o.center) X = x - tw(s, sz, o.b) / 2; cur.push(`BT /${o.b ? 'F2' : 'F1'} ${sz} Tf ${rgb(o.c || '#111111')} rg ${X.toFixed(1)} ${y.toFixed(1)} Td (${pe(s)}) Tj ET`); },
    rect(x, yy, w, h, c) { if (w > 0 && h > 0) cur.push(`${rgb(c)} rg ${x.toFixed(1)} ${yy.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`); },
    hr(c) { cur.push(`${rgb(c || '#dddddd')} RG 0.6 w ${M} ${y.toFixed(1)} m ${W - M} ${y.toFixed(1)} l S`); },
    fit(s, w, sz, b) { s = asc(s); if (tw(s, sz, b) <= w) return s; while (s.length > 1 && tw(s + '...', sz, b) > w) s = s.slice(0, -1); return s + '...'; },
    tw,
    bytes(footer) {
      const objs = [], add = s => (objs.push(s), objs.length);
      add('<< /Type /Catalog /Pages 2 0 R >>'); add('PAGES');
      const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'), kids = [];
      pages.forEach((p, i) => {
        const ft = [`BT /F1 8 Tf ${rgb('#888888')} rg ${M} 24 Td (${pe(footer || '')}) Tj ET`, `BT /F1 8 Tf ${rgb('#888888')} rg ${(W - M - tw('Page ' + (i + 1) + ' of ' + pages.length, 8)).toFixed(1)} 24 Td (Page ${i + 1} of ${pages.length}) Tj ET`];
        const body = p.concat(ft).join('\n'), c = add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`), pg = add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`);
        kids.push(pg + ' 0 R');
      });
      objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
      let out = '%PDF-1.4\n'; const offs = []; objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      const xr = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xr}\n%%EOF`;
      return Buffer.from(out, 'latin1');
    },
  };
  return d;
}

/* a heading with a rule under it */
function heading(doc, title, size = 11) { doc.need(40); doc.text(title, doc.M, size, { b: 1 }); doc.y -= 8; doc.hr(); doc.y -= 14; }
/* rows: [label, value]; fmt(value) → text; lw0: width of the label column (default 120) */
function hbars(doc, title, rows, fmt, lw0) {
  if (!rows.length) return;
  const tot = rows.reduce((s, r) => s + r[1], 0) || 1, mx = Math.max(1, ...rows.map(r => r[1])), lw = lw0 || 120, rw = 118, bx = doc.M + lw + 8, bw = doc.W - doc.M - rw - bx;
  heading(doc, title);
  rows.forEach(([k, v], i) => { doc.need(20); doc.text(doc.fit(k, lw, 9, 1), doc.M, 9, { b: 1 }); doc.rect(bx, doc.y - 3, bw, 10, '#eceef3'); doc.rect(bx, doc.y - 3, Math.max(1.5, bw * v / mx), 10, BARC[i % BARC.length]); doc.text(fmt(v) + '  ' + Math.round(v / tot * 100) + '%', doc.W - doc.M, 9, { right: 1, b: 1 }); doc.y -= 19; });
  doc.y -= 6;
}
/* months: rows [label, value] */
function vbars(doc, title, rows, fmt) {
  if (!rows.length) return;
  const mx = Math.max(1, ...rows.map(r => r[1])), ch = 96, n = rows.length, gap = 10, bw = Math.min(54, (doc.W - 2 * doc.M - gap * (n - 1)) / n);
  doc.need(ch + 100); heading(doc, title);
  const base = doc.y - ch - 22, x0 = doc.M + ((doc.W - 2 * doc.M) - (n * bw + (n - 1) * gap)) / 2;
  rows.forEach(([k, v], i) => { const h = Math.max(1.5, ch * v / mx), x = x0 + i * (bw + gap); doc.rect(x, base, bw, h, BARC[0]); const sv = doc.y; doc.y = base + h + 4; doc.text(fmt(v), x + bw / 2, 8, { center: 1, b: 1 }); doc.y = base - 12; doc.text(k, x + bw / 2, 8, { center: 1, c: '#555555' }); doc.y = sv; });
  doc.y = base - 30;
}
/* tiles: [[label, value], …] in one row */
function kpis(doc, list) {
  doc.need(70); const kw = (doc.W - 2 * doc.M - (list.length - 1) * 10) / list.length;
  list.forEach(([k, v], i) => { const x = doc.M + i * (kw + 10); doc.rect(x, doc.y - 30, kw, 44, '#f3f4f8'); const sv = doc.y; doc.y = sv - 2; doc.text(doc.fit(k, kw - 14, 8), x + 10, 8, { c: '#777777' }); doc.y = sv - 20; doc.text(doc.fit(v, kw - 14, 13, 1), x + 10, 13, { b: 1 }); doc.y = sv; });
  doc.y -= 52;
}
/* cols: [{ h: 'Unit', w: 80, right?: true }], rows: [[cell, …]] */
function table(doc, title, cols, rows, o) {
  o = o || {}; if (title) { doc.need(Math.min(rows.length, 3) * 14 + 70); heading(doc, title); }
  const fs = 8.5, lh = 14, x0 = doc.M, tot = cols.reduce((s, c) => s + c.w, 0), k = (doc.W - 2 * doc.M) / tot, ws = cols.map(c => c.w * k), named = cols.some(c => c.h);
  const head = () => { if (!named) { doc.need(24); return; } doc.need(24); doc.rect(x0 - 4, doc.y - 4, doc.W - 2 * doc.M + 8, 16, '#eef0f6'); let x = x0; cols.forEach((c, i) => { doc.text(c.h, c.right ? x + ws[i] - 4 : x, fs, { b: 1, right: !!c.right }); x += ws[i]; }); doc.y -= lh + 2; };
  head();
  rows.forEach((r, ri) => { if (doc.y - lh < doc.M + 16) { doc.page(); head(); } let x = x0; cols.forEach((c, i) => { doc.text(doc.fit(String(r[i] ?? ''), ws[i] - 6, fs), c.right ? x + ws[i] - 4 : x, fs, { right: !!c.right, c: r.c || '#111111' }); x += ws[i]; }); doc.y -= lh; });
  if (!rows.length) { doc.text(o.empty || '-', x0, fs, { c: '#888888' }); doc.y -= lh; }
  doc.y -= 6;
}

module.exports = { PDFDoc, asc, pe, heading, hbars, vbars, kpis, table, BARC };
