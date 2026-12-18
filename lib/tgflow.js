'use strict';
// What Telegram says and does about issues and expiring documents, without the database: the words (English, Russian, Uzbek), the buttons,
// what a button does to an issue, quiet hours, the expiry steps, and how a driver's "ISSUE …" message is read. Pure functions: easy to test.

const LANGS = ['en', 'ru', 'uz'];
const norm = l => (LANGS.includes(l) ? l : 'en');

// key: [English, Russian, Uzbek]
const W = {
  newIssue: ['❗ <b>New High priority issue</b>', '❗ <b>Новая проблема высокого приоритета</b>', '❗ <b>Yangi yuqori darajali muammo</b>'],
  stillOpen: ['⏰ <b>Still open — {0}</b>', '⏰ <b>Всё ещё открыта — {0}</b>', '⏰ <b>Hali ochiq — {0}</b>'],
  bTake: ['🙋 I’ll take it', '🙋 Беру', '🙋 Olaman'],
  bProg: ['▶️ In progress', '▶️ В работе', '▶️ Jarayonda'],
  bDone: ['✅ Done', '✅ Готово', '✅ Tayyor'],
  bSnooze: ['⏰ Remind tomorrow', '⏰ Напомнить завтра', '⏰ Ertaga eslat'],
  fTake: ['🙋 {0} took it', '🙋 {0} взял(а)', '🙋 {0} oldi'],
  fProg: ['▶️ In progress — {0}', '▶️ В работе — {0}', '▶️ Jarayonda — {0}'],
  fDone: ['✅ Done — {0}', '✅ Готово — {0}', '✅ Tayyor — {0}'],
  fSnooze: ['⏰ Reminder tomorrow — {0}', '⏰ Напомню завтра — {0}', '⏰ Ertaga eslatiladi — {0}'],
  aNoLink: ['Link your Telegram on the site first (Profile → Integrations).', 'Сначала привяжите Telegram на сайте (Профиль → Интеграции).', 'Avval saytda Telegramni ulang (Profil → Integratsiyalar).'],
  aNoAccess: ['This is not allowed for you.', 'Вам это недоступно.', 'Bu siz uchun ruxsat etilmagan.'],
  aGone: ['This issue is not on the site any more.', 'Этой проблемы уже нет на сайте.', 'Bu muammo saytda endi yo‘q.'],
  aOk: ['Saved.', 'Сохранено.', 'Saqlandi.'],
  docHead: ['📄 <b>Documents expiring soon</b>', '📄 <b>Скоро истекают документы</b>', '📄 <b>Muddati tugayotgan hujjatlar</b>'],
  dToday: ['today', 'сегодня', 'bugun'], dTomorrow: ['tomorrow', 'завтра', 'ertaga'],
  dIn: ['in {0} days', 'через {0} дн.', '{0} kundan keyin'],
  dLic: ['Driver licence', 'Водительские права', 'Haydovchilik guvohnomasi'], dMed: ['Medical card', 'Медкарта', 'Tibbiy ma’lumotnoma'], dCab: ['Cab card', 'Cab card', 'Cab card'],
  dt_reg: ['Registration', 'Регистрация', 'Ro‘yxatdan o‘tish'], dt_ins: ['Insurance', 'Страховка', 'Sug‘urta'], dt_perm: ['Permit', 'Разрешение', 'Ruxsatnoma'], dt_ann: ['Annual inspection', 'Годовой осмотр', 'Yillik ko‘rik'], dt_other: ['Document', 'Документ', 'Hujjat'],
  hHead: ['🩺 <b>System check: needs attention</b>', '🩺 <b>Проверка системы: нужно внимание</b>', '🩺 <b>Tizim tekshiruvi: e’tibor kerak</b>'],
  hBack: ['✅ <b>System check: back to normal</b>', '✅ <b>Проверка системы: всё в порядке</b>', '✅ <b>Tizim tekshiruvi: hammasi joyida</b>'],
  hTg: ['Telegram bot: the webhook is not working{0}', 'Telegram-бот: вебхук не работает{0}', 'Telegram bot: webhook ishlamayapti{0}'],
  hSam: ['Samsara: the sync fails{0}', 'Samsara: синхронизация не удаётся{0}', 'Samsara: sinxronlash xato beryapti{0}'],
  hBk: ['Backup: no good copy for more than a day{0}', 'Бэкап: больше суток нет удачной копии{0}', 'Zaxira: bir kundan ortiq vaqtdan beri yaxshi nusxa yo‘q{0}'],
  hDisk: ['The disk is almost full ({0} free)', 'На диске почти не осталось места (свободно {0})', 'Diskda joy deyarli qolmadi ({0} bo‘sh)'],
  hErr: ['The site shows errors to users ({0} in 24 hours)', 'Сайт показывает пользователям ошибки ({0} за 24 часа)', 'Sayt foydalanuvchilarga xato ko‘rsatyapti (24 soatda {0} ta)'],
  drvOk: ['✅ Issue created for unit <b>{0}</b>. The office has been told.', '✅ Проблема по юниту <b>{0}</b> создана. Офис уведомлён.', '✅ <b>{0}</b> unit bo‘yicha muammo ochildi. Ofis xabardor qilindi.'],
  drvHigh: ['✅ Issue created for unit <b>{0}</b> as HIGH priority. The office has been told.', '✅ Проблема по юниту <b>{0}</b> создана с ВЫСОКИМ приоритетом. Офис уведомлён.', '✅ <b>{0}</b> unit bo‘yicha muammo YUQORI daraja bilan ochildi. Ofis xabardor qilindi.'],
  fltNew: ['🛠 <b>Fault code — truck {0}</b>', '🛠 <b>Код неисправности — грузовик {0}</b>', '🛠 <b>Nosozlik kodi — truck {0}</b>'],
  fltMore: ['🛠 <b>More fault codes — truck {0}</b>', '🛠 <b>Новые коды неисправности — грузовик {0}</b>', '🛠 <b>Yana nosozlik kodlari — truck {0}</b>'],
  fltClear: ['✅ Truck {0}: the fault code is gone. The issue stays open until someone checks the truck.', '✅ Грузовик {0}: код неисправности исчез. Проблема остаётся открытой, пока кто-то не проверит машину.', '✅ Truck {0}: nosozlik kodi o‘chdi. Biror kishi tekshirmaguncha issue ochiq qoladi.'],
  lowFuel: ['⛽ <b>Low fuel — truck {0}</b>: {1}% left', '⛽ <b>Мало топлива — грузовик {0}</b>: осталось {1}%', '⛽ <b>Yoqilg‘i kam — truck {0}</b>: {1}% qoldi'],
  lowDef: ['🧪 <b>Low DEF — truck {0}</b>: {1}% left', '🧪 <b>Мало DEF — грузовик {0}</b>: осталось {1}%', '🧪 <b>DEF kam — truck {0}</b>: {1}% qoldi'],
  drvEmpty: ['Please write what is wrong after the word ISSUE, or send a photo with it.', 'Напишите, что случилось, после слова ISSUE или отправьте фото.', 'ISSUE so‘zidan keyin nima bo‘lganini yozing yoki rasm yuboring.'],
  // an invoice that waits for the owner: the message with the “Approve” button
  ivWait: ['⏳ <b>Invoice waits for your approval</b>', '⏳ <b>Инвойс ждёт вашего одобрения</b>', '⏳ <b>Invoice sizning tasdig‘ingizni kutyapti</b>'],
  ivHead: ['🧾 <b>Invoice</b>', '🧾 <b>Инвойс</b>', '🧾 <b>Invoice</b>'],
  ivLimit: ['Over the approval limit of {0}', 'Больше лимита одобрения: {0}', 'Tasdiqlash chegarasi {0} dan yuqori'],
  ivLAmt: ['Amount', 'Сумма', 'Summa'], ivLUnit: ['Unit', 'Юнит', 'Unit'], ivLFor: ['For', 'За что', 'Nima uchun'], ivLVendor: ['Vendor', 'Поставщик', 'Yetkazib beruvchi'], ivLBy: ['Added by', 'Добавил', 'Qo‘shgan'],
  ivBOk: ['✅ Approve', '✅ Одобрить', '✅ Tasdiqlash'], ivBOpen: ['🔎 Open on the site', '🔎 Открыть на сайте', '🔎 Saytda ochish'],
  ivDone: ['✅ <b>Approved</b> by {0} — the company group has the invoice now.', '✅ <b>Одобрено</b>: {0} — инвойс отправлен в группу компании.', '✅ <b>Tasdiqlandi</b>: {0} — invoice kompaniya guruhiga yuborildi.'],
  ivDoneQuiet: ['✅ <b>Approved</b> by {0}.', '✅ <b>Одобрено</b>: {0}.', '✅ <b>Tasdiqlandi</b>: {0}.'],
  ivAns: ['Approved.', 'Одобрено.', 'Tasdiqlandi.'], ivAlready: ['This invoice is already approved.', 'Этот инвойс уже одобрен.', 'Bu invoice allaqachon tasdiqlangan.'],
  ivGone: ['This invoice is not on the site any more.', 'Этого инвойса уже нет на сайте.', 'Bu invoice saytda endi yo‘q.'], ivOnlyOwner: ['Only the owner can approve invoices.', 'Одобрять инвойсы может только владелец.', 'Invoice’larni faqat egasi tasdiqlay oladi.'],
  // someone signed in from a device this account has not used before
  ndHead: ['🔐 <b>New sign-in to your account</b>', '🔐 <b>Новый вход в ваш аккаунт</b>', '🔐 <b>Hisobingizga yangi qurilmadan kirildi</b>'],
  ndBody: ['Device: {0}\nIP: {1}\nTime: {2}\n\nIf this was not you: Profile → Signed-in devices → “Close all other devices”, then change your password.', 'Устройство: {0}\nIP: {1}\nВремя: {2}\n\nЕсли это были не вы: Профиль → Устройства с открытым входом → «Закрыть все остальные устройства», затем смените пароль.', 'Qurilma: {0}\nIP: {1}\nVaqt: {2}\n\nAgar bu siz bo‘lmasangiz: Profil → Kirilgan qurilmalar → “Boshqa hamma qurilmalarni yopish”, so‘ng parolni almashtiring.'],
  // "Send the issue list" (Issues page): the open issues of one company or all of them, each line a link to its entry (only signed-in team members can open it)
  issList: ['📋 <b>Open issues — {0}</b>', '📋 <b>Открытые проблемы — {0}</b>', '📋 <b>Ochiq muammolar — {0}</b>'],
  issListHot: ['❗ <b>High priority issues — {0}</b>', '❗ <b>Проблемы высокого приоритета — {0}</b>', '❗ <b>Yuqori darajali muammolar — {0}</b>'],
  issAll: ['All companies', 'Все компании', 'Barcha kompaniyalar'],
  issTap: ['Tap an issue to read it on the site — team members only.', 'Нажмите на проблему, чтобы прочитать её на сайте — только для команды.', 'Muammoni saytda o‘qish uchun ustiga bosing — faqat jamoa a’zolari uchun.'],
  issMore: ['…and {0} more — see them on the site: {1}', '…и ещё {0} — смотрите на сайте: {1}', '…yana {0} ta — saytda ko‘ring: {1}'],
  // the daily summary of the errors the site's own pages ran into
  edHead: ['🐞 <b>The site’s pages had {0} errors in the last 24 hours</b>', '🐞 <b>На страницах сайта за 24 часа: {0} ошибок</b>', '🐞 <b>Saytning sahifalarida 24 soatda {0} ta xato bo‘ldi</b>'],
  edFoot: ['Details: Profile → System → Page errors.', 'Подробности: Профиль → Система → Ошибки страницы.', 'Batafsil: Profil → Tizim → Sahifa xatolari.'],
};
function T(lang, key, ...a) {
  const e = W[key]; let s = e ? e[LANGS.indexOf(norm(lang))] || e[0] : String(key);
  a.forEach((v, i) => { s = s.split('{' + i + '}').join(String(v)); });
  return s;
}
// "3 days" in the three languages (Russian has three forms)
function ageWord(lang, n) {
  n = Math.max(0, Math.floor(+n || 0)); lang = norm(lang);
  if (lang === 'ru') { const m10 = n % 10, m100 = n % 100; return n + ' ' + (m10 === 1 && m100 !== 11 ? 'день' : m10 >= 2 && m10 <= 4 && !(m100 >= 12 && m100 <= 14) ? 'дня' : 'дней'); }
  if (lang === 'uz') return n + ' kun';
  return n + (n === 1 ? ' day' : ' days');
}

/* ---------- the button under the “invoice waits for approval” message ---------- */
const ivCb = id => 'ia:' + id;
function parseIv(data) { const m = /^ia:([A-Za-z0-9_-]{1,40})$/.exec(String(data || '')); return m ? { id: m[1] } : null; }
function ivKeyboard(lang, id, url) {
  const row = [{ text: T(lang, 'ivBOk'), callback_data: ivCb(id) }];
  if (url) row.push({ text: T(lang, 'ivBOpen'), url });
  return { inline_keyboard: [row] };
}

/* ---------- the buttons under an issue message ---------- */
const ACTIONS = ['take', 'prog', 'done', 'snooze'];
const cbData = (action, id) => 'i:' + action + ':' + id;
function parseCb(data) {
  const m = /^i:(take|prog|done|snooze):([A-Za-z0-9_-]{1,40})$/.exec(String(data || ''));
  return m ? { action: m[1], id: m[2] } : null;
}
function keyboard(rec, lang) {
  if (!rec || rec.status === 'closed') return { inline_keyboard: [] };
  const b = (a, k) => ({ text: T(lang, k), callback_data: cbData(a, rec.id) });
  return { inline_keyboard: [[b('take', 'bTake'), ...(rec.stage === 'prog' ? [] : [b('prog', 'bProg')])], [b('done', 'bDone'), b('snooze', 'bSnooze')]] };
}

/* what a button does to the issue record. who = { id, name }; localHm = "HH:MM" where the company is (for "tomorrow"); returns the new record and the footer key */
function applyAction(rec, action, who, now, localHm) {
  const r = { ...rec }, name = (who && who.name) || '';
  const log = (act) => { r.log = [...(Array.isArray(r.log) ? r.log : []), { at: now, by: name, act }].slice(-30); };
  if (action === 'take') { r.owner = who.id; log('tg:take'); return { rec: r, foot: 'fTake', changed: true }; }
  if (action === 'prog') { if (r.status === 'closed') { r.status = 'open'; delete r.closedAt; delete r.closedBy; } r.stage = 'prog'; if (!r.owner) r.owner = who.id; r.stAt = now; delete r.snz; log('tg:prog'); return { rec: r, foot: 'fProg', changed: true }; }
  if (action === 'done') { if (r.status === 'closed') return { rec: r, foot: 'fDone', changed: false }; r.status = 'closed'; r.closedAt = now; r.closedBy = name; delete r.stage; delete r.snz; r.stAt = now; log('tg:done'); return { rec: r, foot: 'fDone', changed: true }; }
  if (action === 'snooze') {
    const m = /^(\d\d):(\d\d)$/.exec(localHm || ''), cur = m ? +m[1] * 60 + +m[2] : 12 * 60;
    let mins = (8 * 60 - cur + 1440) % 1440; if (mins < 240) mins += 1440;   // the next 08:00 that is at least four hours away
    r.snz = now + mins * 60e3; log('tg:snooze'); return { rec: r, foot: 'fSnooze', changed: true };
  }
  return { rec: r, foot: null, changed: false };
}

/* ---------- the text of an issue message ---------- */
const lineOf = (i, esc) => '• ' + esc(i.title || '–') + (i.desc ? ' — ' + esc(i.desc) : '');
function issueText(lang, head, rec, esc, foot) { return head + '\n' + lineOf(rec, esc) + (foot ? '\n\n' + foot : ''); }

/* ---------- quiet hours: { on, from: "22:00", to: "06:00" } ---------- */
const hmOk = v => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
function inQuiet(q, hm) {
  if (!q || q.on === false || !hmOk(q.from) || !hmOk(q.to) || !hmOk(hm) || q.from === q.to) return false;
  return q.from < q.to ? hm >= q.from && hm < q.to : hm >= q.from || hm < q.to;
}

/* ---------- documents: the days before the end at which people are told ---------- */
const DOC_STEPS = [30, 14, 7];
function docStep(daysLeft) { if (daysLeft == null || !isFinite(daysLeft) || daysLeft < 0) return null; const s = DOC_STEPS.filter(x => daysLeft <= x); return s.length ? Math.min(...s) : null; }
const stepsDone = step => DOC_STEPS.filter(x => x >= step);   // telling at 14 also settles 30 (a document added late is told once)
function whenWord(lang, n) { return n === 0 ? T(lang, 'dToday') : n === 1 ? T(lang, 'dTomorrow') : T(lang, 'dIn', n); }

/* ---------- a driver's message in a truck's group ---------- */
const TRIG = /^\s*[#!]?(issues?|problems?|muammo|muammolar|проблем[аы]?|неисправност[ьи])(?![\p{L}\p{N}_])\s*[:\-–—,.]*\s*([\s\S]*)$/iu;
function parseDriverIssue(text) {
  const m = TRIG.exec(String(text || '')); if (!m) return null;
  return { rest: m[2].replace(/[ \t]*\n[ \t]*/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000) };
}
const URGENT = /(\burgent\b|\basap\b|\bemergency\b|\bbreak(ing)? ?down\b|\bbroke ?down\b|\btow(ed|ing)?\b|\bstranded\b|\baccident\b|!!|срочно|авари[яию]|эвакуатор|shoshilinch|avariya|evakuator)/i;
const isUrgent = text => URGENT.test(String(text || ''));

module.exports = { LANGS, norm, T, W, ivCb, parseIv, ivKeyboard, ageWord, ACTIONS, cbData, parseCb, keyboard, applyAction, lineOf, issueText, hmOk, inQuiet, DOC_STEPS, docStep, stepsDone, whenWord, parseDriverIssue, isUrgent };
