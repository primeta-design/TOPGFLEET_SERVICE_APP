'use strict';
// A picture of a receipt / invoice / work order sent to the bot becomes a DRAFT invoice; one button saves it.
// Pure helpers (no database, no network): the words in three languages, how the draft is built from what the AI read, the buttons.

const Dupes = require('./dupes');
const LANGS = ['en', 'ru', 'uz'];
const norm = l => (LANGS.includes(l) ? l : 'en');

// key: [English, Russian, Uzbek]
const W = {
  head: ['🧾 <b>Invoice draft</b>', '🧾 <b>Черновик инвойса</b>', '🧾 <b>Invoys qoralamasi</b>'],
  shop: ['Shop', 'Магазин / сервис', 'Shop'], num: ['Invoice no.', 'Номер', 'Raqam'], date: ['Date', 'Дата', 'Sana'], total: ['Total', 'Сумма', 'Jami'],
  unit: ['Unit', 'Юнит', 'Unit'], reason: ['Reason', 'Причина', 'Sabab'], method: ['Paid with', 'Оплата', 'To‘lov'], note: ['Note', 'Заметка', 'Izoh'],
  truck: ['truck', 'грузовик', 'truck'], trailer: ['trailer', 'прицеп', 'trailer'], noUnit: ['not on the site', 'нет на сайте', 'saytda yo‘q'],
  today: ['today — not on the picture', 'сегодня — на фото нет', 'bugun — rasmda yo‘q'], unsure: ['hard to read', 'плохо видно', 'yomish qiyin'], missing: ['not found', 'не найдено', 'topilmadi'],
  foot: ['Check it and press the button. Fields marked ⚠️ were hard to read.', 'Проверьте и нажмите кнопку. Поля с ⚠️ плохо видно.', 'Tekshirib, tugmani bosing. ⚠️ belgili maydonlarni o‘qish qiyin bo‘ldi.'],
  noAmt: ['I could not find the total on this picture, so I cannot make an invoice from it. Send a clearer picture or add the invoice on the site.', 'Я не нашёл сумму на этом фото, поэтому не могу создать инвойс. Пришлите более чёткое фото или добавьте инвойс на сайте.', 'Rasmdan jami summani topa olmadim, shuning uchun invoys yarata olmayman. Aniqroq rasm yuboring yoki invoysni saytda qo‘shing.'],
  dupWarn: ['⚠️ Looks like an invoice that is already on the site: {0}', '⚠️ Похоже, такой инвойс уже есть на сайте: {0}', '⚠️ Bunday invoys saytda bor ko‘rinadi: {0}'],
  bOk: ['✅ Create invoice', '✅ Создать инвойс', '✅ Invoys yaratish'], bNo: ['✖ Cancel', '✖ Отмена', '✖ Bekor qilish'], bDup: ['Save anyway', 'Всё равно сохранить', 'Baribir saqlash'],
  saved: ['✅ <b>Invoice saved</b> — {0}. Open it on the site (Invoices) to change anything.', '✅ <b>Инвойс сохранён</b> — {0}. Откройте его на сайте (Invoices), чтобы что-то изменить.', '✅ <b>Invoys saqlandi</b> — {0}. Biror narsani o‘zgartirish uchun saytda (Invoices) oching.'],
  savedWait: ['✅ <b>Invoice saved</b> — {0}. It is over the limit, so it waits for the owner’s approval.', '✅ <b>Инвойс сохранён</b> — {0}. Сумма выше лимита, поэтому ждёт одобрения владельца.', '✅ <b>Invoys saqlandi</b> — {0}. Summa limitdan oshgani uchun egasining tasdig‘ini kutadi.'],
  dupAsk: ['⚠️ <b>Not saved.</b> This looks like an invoice that is already on the site ({0}). Save it anyway?', '⚠️ <b>Не сохранено.</b> Похоже, такой инвойс уже есть на сайте ({0}). Всё равно сохранить?', '⚠️ <b>Saqlanmadi.</b> Bunday invoys saytda bor ko‘rinadi ({0}). Baribir saqlansinmi?'],
  cancelled: ['✖ Cancelled. Nothing was saved.', '✖ Отменено. Ничего не сохранено.', '✖ Bekor qilindi. Hech narsa saqlanmadi.'],
  gone: ['This draft is not available any more (it was saved, cancelled or is too old). Send the picture again.', 'Этот черновик больше недоступен (сохранён, отменён или устарел). Пришлите фото ещё раз.', 'Bu qoralama endi mavjud emas (saqlangan, bekor qilingan yoki eskirgan). Rasmni qayta yuboring.'],
  fail: ['I could not save it: {0}', 'Не удалось сохранить: {0}', 'Saqlab bo‘lmadi: {0}'],
  eKey: ['⚠️ The AI is not set up on this site (no API key).', '⚠️ ИИ на сайте не настроен (нет ключа API).', '⚠️ Saytda AI sozlanmagan (API kaliti yo‘q).'],
  eCap: ['⚠️ This month’s AI budget is used up.', '⚠️ Месячный бюджет ИИ исчерпан.', '⚠️ Shu oyning AI byudjeti tugadi.'],
  eRate: ['⚠️ Too many pictures in the last hour. Try again later.', '⚠️ Слишком много фото за последний час. Попробуйте позже.', '⚠️ So‘nggi soatda rasmlar juda ko‘p. Keyinroq urinib ko‘ring.'],
  eBusy: ['⚠️ I could not read the picture right now. Try again in a minute, or add the invoice on the site.', '⚠️ Сейчас не получилось прочитать фото. Попробуйте через минуту или добавьте инвойс на сайте.', '⚠️ Hozir rasmni o‘qiy olmadim. Bir daqiqadan keyin urinib ko‘ring yoki invoysni saytda qo‘shing.'],
};
function T(lang, key, ...a) { const e = W[key]; let s = e ? e[LANGS.indexOf(norm(lang))] || e[0] : String(key); a.forEach((v, i) => { s = s.split('{' + i + '}').join(String(v)); }); return s; }

/* ---------- is this picture meant to become an invoice? ---------- */
// no caption at all, or a first word like invoice / receipt / чек / hisob; the rest of the caption is a hint (a unit number, a note)
const WORD = /^\s*[#!]?(invoices?|inv|receipts?|bills?|chek|check|чек|счет|счёт|накладная|квитанция|hisob|faktura|kvitansiya)(?![\p{L}\p{N}_])\s*[:\-–—,.]*\s*([\s\S]*)$/iu;
function readCaption(text) {
  const t = String(text || '').trim();
  if (!t) return { want: true, rest: '' };
  const m = WORD.exec(t); return m ? { want: true, rest: m[2].trim().slice(0, 200) } : { want: false, rest: '' };
}

/* ---------- from the AI's fields to an invoice ---------- */
// "Unit #4381", "T-4381", "TRK 4381" and "4381" are the same unit: the words in front are dropped (as long as a number follows)
const UNIT_PRE = /^\s*(unit|truck|trk|trl|trailer|tr|t|№|#)(?![a-z])\s*[:#-]?\s*(?=.*\d)/;
const unitKey = s => { let x = String(s || '').toLowerCase(); for (let i = 0; i < 4; i++) { const y = x.replace(UNIT_PRE, ''); if (y === x) break; x = y; } return x.replace(/[^a-z0-9]/g, ''); };
// the one unit with this number (archived ones are left out). Two units with the same number in different companies are not guessed.
function findUnit(list, raw, co) {
  const k = unitKey(raw); if (!k) return null;
  let same = (list || []).filter(u => !u.archived && unitKey(u.num) === k);
  if (same.length > 1 && co) same = same.filter(u => u.company === co);
  return same.length === 1 ? same[0] : null;
}
const shopKey = s => String(s || '').toLowerCase().replace(/\b(inc|llc|ltd|corp|co|company)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
function knownShop(vend, raw) {
  const k = shopKey(raw); if (!k) return null;
  const L = (vend || []).filter(v => v && v.name);
  return L.find(v => String(v.name).trim().toLowerCase() === String(raw).trim().toLowerCase()) || L.find(v => shopKey(v.name) === k) || null;
}
const ymd = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

// ctx: { DB, S, today, user, limit } — returns { data, shown, low, none } (data is what save_record gets)
function buildDraft(scan, hint, ctx) {
  const f = (scan && scan.fields) || {}, cf = (scan && scan.conf) || {}, { DB, S } = ctx, today = ctx.today;
  const comps = (S && S.comps) || [], mine = comps.filter(c => !ctx.allowed || ctx.allowed.has(c.id));
  const reason = f.reason || '';
  const tl = [DB.trucks, DB.trailers];
  if (reason === 'trailer') tl.reverse();
  let truck = null, trailer = null, kind = null;
  const lookup = raw => { for (const list of tl) { const u = findUnit(list, raw); if (u) { const isTruck = list === DB.trucks; if (isTruck) truck = u; else trailer = u; kind = isTruck ? 'truck' : 'trailer'; return true; } } return false; };
  let unitRaw = f.unit || '';
  if (unitRaw) lookup(unitRaw);
  if (!truck && !trailer && hint) {   // the caption may name the unit: "invoice 4381", "chek unit T-77"
    const tok = String(hint).split(/[\s,;:()]+/).filter(Boolean), cand = [...tok, ...tok.slice(1).map((w, i) => tok[i] + w)];
    const hit = cand.find(c => /\d/.test(c) && lookup(c)); if (hit) unitRaw = unitRaw || hit; else if (!unitRaw) unitRaw = tok.find(c => /\d/.test(c) && c.length <= 12) || '';
  }
  const unit = truck || trailer;
  const co = (unit && unit.company) || (mine.length === 1 ? mine[0].id : '');
  const shop = knownShop(DB.vend, f.vendor);
  const data = {
    vendor: shop ? shop.name : f.vendor || '', num: f.number || '', date: ymd(f.date) ? f.date : today, amt: +f.amount || 0, reason: reason || 'other',
    method: f.method || '', who: 'co', drv: f.driver || '', notes: f.description || '', truck: truck ? truck.id : '', trailer: trailer ? trailer.id : '',
    truckT: !unit && unitRaw && reason !== 'trailer' ? String(unitRaw).slice(0, 40) : '', trailerT: !unit && unitRaw && reason === 'trailer' ? String(unitRaw).slice(0, 40) : '',
    co, split: [], sby: 'pct', tp: null, free: false, src: 'tg',
  };
  if (ctx.file) data.files = [{ id: ctx.file.id, name: ctx.file.name, mime: ctx.file.mime, size: ctx.file.size }];
  if (ctx.limit > 0 && !ctx.owner && data.amt > ctx.limit) data.pend = true;
  const low = Object.keys(f).filter(k => cf[k] != null && cf[k] < 0.6);
  const dup = Dupes.findInvoiceDup(DB.inv, data);
  return { data, shown: { shop: !!shop, unit: unit ? { num: unit.num, kind, co: (comps.find(c => c.id === unit.company) || {}).n || '' } : null, unitRaw, dateGiven: ymd(f.date) }, low, none: !(data.amt > 0), dup: dup ? dup.rec : null };
}

const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usDate = d => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ''); return m ? `${m[2]}/${m[3]}/${m[1]}` : String(d || ''); };
const REASONS = { truck: 'Truck Issue', trailer: 'Trailer Issue', tires: 'Tires', tow: 'Towing', parts: 'Parts', fuel: 'Fuel', lumper: 'Lumper fee', parking: 'Parking', other: 'Other' };
const METHODS = { efs: 'EFS Money Code', ccheck: 'Comcheck', cc: 'Credit Card', zelle: 'Zelle', chk: 'ACH / WIRE / Other' };

function draftText(lang, d, esc) {
  const x = d.data, s = d.shown, warn = k => (d.low.includes(k) ? ' ⚠️' : ''), line = (label, val) => `${T(lang, label)}: ${val}`, L = [T(lang, 'head')];
  if (d.dup) L.push(T(lang, 'dupWarn', esc((d.dup.num ? '#' + d.dup.num + ' ' : '') + (d.dup.vendor || '–') + ', ' + usDate(d.dup.date) + ', ' + money(d.dup.amt))));
  L.push(line('shop', x.vendor ? '<b>' + esc(x.vendor) + '</b>' + warn('vendor') : T(lang, 'missing') + ' ⚠️'));
  if (x.num) L.push(line('num', esc(x.num) + warn('number')));
  L.push(line('date', usDate(x.date) + (s.dateGiven ? warn('date') : ' (' + T(lang, 'today') + ')')));
  L.push(line('total', x.amt > 0 ? '<b>' + money(x.amt) + '</b>' + warn('amount') : T(lang, 'missing') + ' ⚠️'));
  if (s.unit) L.push(line('unit', '<b>' + esc(s.unit.num) + '</b> (' + T(lang, s.unit.kind) + (s.unit.co ? ', ' + esc(s.unit.co) : '') + ')' + warn('unit')));
  else if (s.unitRaw) L.push(line('unit', esc(s.unitRaw) + ' — ' + T(lang, 'noUnit') + ' ⚠️'));
  if (REASONS[x.reason]) L.push(line('reason', REASONS[x.reason] + warn('reason')));
  if (METHODS[x.method]) L.push(line('method', METHODS[x.method] + warn('method')));
  if (x.notes) L.push(line('note', esc(x.notes)));
  return L.join('\n') + '\n\n' + (d.none ? T(lang, 'noAmt') : T(lang, 'foot'));
}

/* ---------- the buttons ---------- */
const cbData = (action, token) => 'r:' + action + ':' + token;
function parseCb(data) { const m = /^r:(ok|no|dup):([A-Za-z0-9_-]{8,24})$/.exec(String(data || '')); return m ? { action: m[1], token: m[2] } : null; }
function keyboard(lang, token, opt) {
  opt = opt || {};
  const row = [];
  if (!opt.noCreate) row.push({ text: T(lang, opt.dup ? 'bDup' : 'bOk'), callback_data: cbData(opt.dup ? 'dup' : 'ok', token) });
  row.push({ text: T(lang, 'bNo'), callback_data: cbData('no', token) });
  return { inline_keyboard: [row] };
}

module.exports = { LANGS, norm, W, T, readCaption, findUnit, knownShop, buildDraft, draftText, cbData, parseCb, keyboard, money, usDate };
