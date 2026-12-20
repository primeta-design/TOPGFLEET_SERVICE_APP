'use strict';
// The weekly PTI report for all companies together: a PDF (overview with charts, then per company who has NOT sent and who has) and a short Telegram text.
// The numbers come from lib/pti.js (weekReport); the drawing helpers from lib/pdf.js. Same layout as the report the site makes in the browser.
const P = require('./pdf');
const GRN = '#16a34a', RED = '#dc2626', GREY = '#6b7280', INK = '#14161a', AMB = '#b7791f';
const pct = (d, e) => e ? Math.round(d * 100 / e) : 0;
const tot = rows => { const e = rows.length, d = rows.filter(r => r.done).length; return { d, e, m: e - d, rem: rows.reduce((n, r) => n + (r.rem || 0), 0), p: pct(d, e) }; };

function build(rep) {
  const doc = P.PDFDoc(595, 842), M = doc.M, R = doc.W - M, all = rep.cos.flatMap(c => c.rows), A0 = tot(all), multi = rep.cos.length > 1;
  const T = (s, x, sz, o, yb) => { doc.y = yb; doc.text(s, x, sz, o); };
  const wrapT = (s, w, sz) => { const out = []; let cur = ''; String(s || '').split(/\s+/).filter(Boolean).forEach(wd => { const nx = cur ? cur + ' ' + wd : wd; if (doc.tw(nx, sz) <= w) cur = nx; else { if (cur) out.push(cur); cur = wd; } }); if (cur) out.push(cur); return out.length ? out : ['']; };
  const kpi = list => { const top = doc.y, kw = (R - M - 3 * 10) / 4; list.forEach(([l, v, s2, c], i) => { const x = M + i * (kw + 10); doc.rect(x, top - 50, kw, 50, '#f3f4f7'); if (c) doc.rect(x + 12, top - 17, 6, 6, c); T(l, x + (c ? 22 : 12), 7.5, { b: 1, c: GREY }, top - 16); T(v, x + 12, 15, { b: 1, c: INK }, top - 33); T(s2, x + 12, 8, { c: GREY }, top - 44); }); doc.y = top - 74; };
  const kp = x => kpi([['PTIs SENT', `${x.d} / ${x.e}`, `${x.p}% done`, GRN], ['MISSED', String(x.m), x.e ? pct(x.m, x.e) + '% of expected' : '', RED], ['DONE', x.p + '%', 'this week', ''], ['REMINDERS', String(x.rem), 'sent by the bot', '']]);
  const head = (co, sub) => { doc.page(); doc.y = 842 - 48; doc.text(co, M, 10, { b: 1, c: GREY }); doc.y -= 30; doc.text('PTI report', M, 26, { b: 1, c: INK }); doc.y -= 22; doc.text(rep.period, M, 12.5, { c: '#222222' }); doc.y -= 15; doc.text(sub + ' · made ' + rep.made, M, 9, { c: GREY }); doc.y -= 20; };
  const h2 = (title, sub) => { doc.need(70); doc.text(title, M, 15, { b: 1, c: INK }); doc.y -= 13; if (sub) { doc.text(sub, M, 8.5, { c: GREY }); doc.y -= 14; } else doc.y -= 4; };
  const stack = (top, x0, w, p, h) => { const g = w * p / 100; doc.rect(x0, top, w, h, '#fbe3e3'); doc.rect(x0, top, Math.max(p > 0 ? 1.6 : 0, g), h, GRN); if (p < 100 && p > 0) doc.rect(x0 + g, top, w - g, h, '#f4b4b4'); };
  const band = (name, right, color) => { const top = doc.y; doc.rect(M, top - 22, R - M, 22, '#e6e9ef'); doc.rect(M + 7, top - 15, 8, 8, color); T(doc.fit(name + ' (continued)', 360, 10.5, 1), M + 22, 10.5, { b: 1, c: INK }, top - 15.5); T(right, R - 8, 10, { b: 1, right: 1, c: INK }, top - 15.5); doc.y = top - 22; };
  const hdr = cols => { const top = doc.y; doc.rect(M, top - 18, R - M, 18, '#eef0f5'); cols.forEach(([s2, x]) => T(s2, x, 7.5, { b: 1, c: GREY }, top - 12.5)); doc.y = top - 18; };

  head(multi ? 'All companies' : (rep.cos[0] ? rep.cos[0].name : 'No units'), `${all.length} units` + (multi ? ` · ${rep.cos.length} companies` : ''));
  kp(A0);
  h2('This week at a glance', `${A0.d} of ${A0.e} expected PTIs were sent. Green = sent, red = still missing.`);
  { const top = doc.y - 16; stack(top, M, R - M, A0.p, 16); T(`${A0.d} sent · ${A0.p}%`, M + 8, 9, { b: 1, c: '#ffffff' }, top + 4.5); if (A0.p < 100) T(`${A0.m} missing · ${100 - A0.p}%`, R - 8, 9, { b: 1, right: 1, c: '#7a1d1d' }, top + 4.5); doc.y = top - 22; }
  if (multi) {
    h2('By company', 'Share of the expected PTIs each company sent. Worst first, so you see who needs a call.');
    rep.cos.map(c => ({ c, x: tot(c.rows) })).sort((a, b) => a.x.p - b.x.p || b.x.e - a.x.e).forEach(({ c, x }) => {
      doc.need(34); const top = doc.y; doc.rect(M, top - 9, 8, 8, c.color || '#3b82f6'); T(doc.fit(c.name, 150, 9.5, 1), M + 14, 9.5, { b: 1, c: INK }, top - 8);
      stack(top - 10, 200, R - 200 - 100, x.p, 10); T(`${x.d} / ${x.e}  ·  ${x.p}%`, R, 9.5, { b: 1, right: 1, c: x.p >= 80 ? GRN : x.p >= 50 ? '#b7791f' : RED }, top - 8);
      T(`${c.rows.length} units · ${x.m} missing · ${x.rem} reminders`, 200, 7.5, { c: GREY }, top - 21); doc.y = top - 31;
    });
  }
  if ((rep.byDay || []).some(Boolean)) P.vbars(doc, 'PTIs sent, day by day', ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((k, i) => [k, rep.byDay[i] || 0]), v => String(v));
  if ((rep.why || []).length) P.hbars(doc, 'Reminders given to the units still missing', rep.why, v => String(v), 170);
  if ((rep.off || []).length) {   // the units the bot did not remind because of their status (In Shop, Out of Service …): who, which status, which company
    const O = rep.off, LC = multi ? [['UNIT', M + 8], ['STATUS', 120], ['COMPANY', 235], ['DRIVER', 400]] : [['UNIT', M + 8], ['STATUS', 120], ['DRIVER', 235]], dx = multi ? 400 : 235;
    doc.need(90); P.heading(doc, 'Units that were not reminded');
    wrapT(`The bot does not remind a unit while its status is counted as OFF, so ${O.length === 1 ? 'this unit' : 'these ' + O.length + ' units'} got no reminder. The status shown is the one the unit has today.`, R - M, 8.5).forEach(l => { doc.text(l, M, 8.5, { c: GREY }); doc.y -= 11; });
    doc.y -= 4; hdr(LC); let n = 0;
    O.forEach(o => { if (doc.y - 15 < 56) { doc.page(); doc.y = 842 - 40; P.heading(doc, 'Units that were not reminded (continued)'); hdr(LC); }
      const top = doc.y; if (n++ % 2) doc.rect(M, top - 15, R - M, 15, '#f6f7f9');
      T(doc.fit(o.num, 76, 9.5, 1), M + 8, 9.5, { b: 1, c: INK }, top - 11); T(doc.fit(o.status, 112, 9, 1), 120, 9, { b: 1, c: AMB }, top - 11);
      if (multi) T(doc.fit(o.company, 158, 8.5), 235, 8.5, { c: '#222222' }, top - 11);
      T(doc.fit(o.driver || '-', R - dx - 6, 8.5), dx, 8.5, { c: '#555555' }, top - 11); doc.y = top - 15; });
    doc.y -= 10;
  }

  rep.cos.forEach(co => {
    const X = tot(co.rows), bad = co.rows.filter(r => !r.done).sort((a, b) => P.asc(a.num).localeCompare(P.asc(b.num), 'en', { numeric: true })), good = co.rows.filter(r => r.done).sort((a, b) => P.asc(a.num).localeCompare(P.asc(b.num), 'en', { numeric: true }));
    head(co.name, `${co.rows.length} units`); kp(X);
    doc.text(`Not sent - ${bad.length} of ${co.rows.length} units`, M, 13, { b: 1, c: RED }); doc.y -= 8;
    if (!bad.length) { doc.y -= 6; doc.text('Every unit sent its PTI. Nothing to chase.', M, 9.5, { c: GREY }); doc.y -= 18; }
    else {
      doc.y -= 2; const BC = [['UNIT', M + 8], ['REMINDED (TIMES, DAYS, HOURS)', 160]]; hdr(BC); let n = 0;
      bad.forEach(r => { const RL = r.rem ? wrapT(`${r.rem}x  ${r.remTxt}`, R - 160 - 6, 8.5).slice(0, 5) : r.off ? ['Not reminded - ' + r.off, 'Its status is counted as OFF, the bot skips it'] : ['Not reminded yet'], h = Math.max(RL.length, 2) * 10.5 + 8;
        if (doc.y - h < 56) { doc.page(); doc.y = 842 - 40; band(co.name, `${X.d} / ${X.e} sent`, co.color || '#3b82f6'); hdr(BC); }
        const top = doc.y; if (n++ % 2) doc.rect(M, top - h, R - M, h, '#f6f7f9');
        T(doc.fit(r.num, 100, 9.5, 1), M + 8, 9.5, { b: 1, c: INK }, top - 13); if (r.driver) T(doc.fit(r.driver, 100, 7.5), M + 8, 7.5, { c: '#8a909c' }, top - 23);
        RL.forEach((l, i) => T(l, 160, i && !r.rem ? 7.5 : 8.5, { c: r.rem ? '#222222' : r.off && !i ? AMB : GREY, b: r.off && !r.rem && !i ? 1 : 0 }, top - 13 - i * 10.5)); doc.y = top - h; });
    }
    doc.y -= 18; if (doc.y < 130) { doc.page(); doc.y = 842 - 40; }
    doc.text(`Sent - ${good.length} of ${co.rows.length} units`, M, 13, { b: 1, c: GRN }); doc.y -= 8;
    if (!good.length) { doc.y -= 6; doc.text('No unit has sent its PTI yet.', M, 9.5, { c: GREY }); doc.y -= 14; }
    else {
      doc.y -= 2; const GC = [['UNIT', M + 8], ['SENT AT', 215], ['ACCEPTED BY', 340]]; hdr(GC); let n = 0;
      good.forEach(r => { if (doc.y - 24 < 56) { doc.page(); doc.y = 842 - 40; band(co.name, `${X.d} / ${X.e} sent`, co.color || '#3b82f6'); hdr(GC); }
        const top = doc.y; if (n++ % 2) doc.rect(M, top - 22, R - M, 22, '#f6f7f9');
        T(doc.fit(r.num, 150, 9.5, 1), M + 8, 9.5, { b: 1, c: INK }, top - 13); if (r.driver) T(doc.fit(r.driver, 150, 7.5), M + 8, 7.5, { c: '#8a909c' }, top - 23);
        T(r.sentTxt || '-', 215, 8.5, { c: '#222222' }, top - 13); T(doc.fit((r.by || '-') + (r.n > 1 ? ` · ${r.n} files` : ''), R - 340 - 6, 8.5), 340, 8.5, { c: '#555555' }, top - 13); doc.y = top - 22; });
    }
  });
  return doc.bytes('TOPGFLEET - PTI report - ' + rep.period);
}

// the short message that goes with the PDF (Telegram HTML)
function text(rep, esc) {
  const all = rep.cos.flatMap(c => c.rows), A = tot(all), dot = p => p >= 80 ? '🟢' : p >= 50 ? '🟡' : '🔴';
  const L = [`📋 <b>PTI weekly report</b> — ${esc(rep.period)}`, '', `All companies: <b>${A.d} / ${A.e}</b> PTIs sent (${A.p}%) · ${A.m} missing`];
  if (rep.cos.length) L.push('');
  rep.cos.map(c => ({ c, x: tot(c.rows) })).sort((a, b) => a.x.p - b.x.p || b.x.e - a.x.e).forEach(({ c, x }) => {
    L.push(`${dot(x.p)} <b>${esc(c.name)}</b> — ${x.d} / ${x.e} (${x.p}%)`);
    const miss = c.rows.filter(r => !r.done).map(r => r.num); if (miss.length) L.push(`     ❌ ${esc(miss.slice(0, 20).join(', '))}${miss.length > 20 ? ' … +' + (miss.length - 20) : ''}`);
  });
  if ((rep.off || []).length) L.push('', `🔕 <b>Not reminded</b> (status counted as OFF): ${esc(rep.off.slice(0, 20).map(o => `${o.num} (${o.status})`).join(', '))}${rep.off.length > 20 ? ' … +' + (rep.off.length - 20) : ''}`);
  L.push('', 'The full report is attached as a PDF.');
  return L.join('\n');
}
module.exports = { build, text, tot };
