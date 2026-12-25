'use strict';
// The notes on an issue are for the team, never for Management; the issue list goes to Telegram as short lines grouped by company; "Conclusion with AI".
//  · Management: the server does not send them the notes (/api/state), their assistant does not see them, and the page draws no notes (no block, no last-note line, no counter) and no AI button
//  · the team (owner, members): the notes as before; under them "Conclusion with AI" for the people the owner gave the AI to: the AI reads the issue and every note (oldest first), in the language of the screen,
//    20 an hour each, the monthly budget counts, every request is in the AI log; nothing to read → no request
//  · the issue list in Telegram, as
//      ———————————————  /  company  /  "unit - what is wrong" (one short line, no details)  /  ———————————————
//    the fleet-team group: every line a link to /issue/<id> (which opens at the notes); the managers groups: only their own company, no links; the person ticks which managers groups get it
//  · the send times post the same full list to the fleet-team group; "Send the list now" too
//  · a link from Telegram (/issue/<id>) opens the issue at its notes
// Fake Telegram + fake Anthropic API (no network): nothing is ever posted to a real chat, nothing calls a real AI.
const { JSDOM, VirtualConsole } = require('jsdom');
const SENT = [], ANTH = []; const realFetch = global.fetch;
let CONCL = null;   // what the fake model answers to a request: (body) -> { content, stop_reason } | 'error'
global.fetch = (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.anthropic.com/')) {
    const b = JSON.parse(o.body); ANTH.push(b);
    const out = CONCL ? CONCL(b) : { content: [{ type: 'text', text: 'The cord was cut near the 7-pin; a new cord has arrived and will be fitted tomorrow.' }], stop_reason: 'end_turn' };
    if (out === 'error') return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ usage: { input_tokens: 400, output_tokens: 60 }, ...out }) });
  }
  if (url.startsWith('https://api.telegram.org/bot')) {
    const m = url.split('/').pop(), b = o && typeof o.body === 'string' ? JSON.parse(o.body) : {}; SENT.push({ m, b });
    const res = m === 'getMe' ? { ok: true, result: { username: 'testbot', id: 7 } } : { ok: true, result: { message_id: SENT.length } };
    return Promise.resolve({ json: async () => res });
  }
  return realFetch(u, o);
};
let H;
(async () => {
  const SITE = 'https://fleet.example.com';
  H = await require('./_h').boot(54372, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890', PUBLIC_URL: SITE, OPS_OFF: '1' }); const { ok, sleep } = H;
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  const base = 'http://localhost:' + H.port, errs = [], TG = require('../lib/telegram');
  const boss = H.client(), mia = H.client(), vw = H.client();
  let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  r = await boss.call('POST', '/api/users', { name: 'Mia', username: 'mia', email: 'mia@example.com', role: 'member', password: 'Purple-Anchor-42' }); ok(r.s === 200, 'a team member exists'); const miaId = r.j && r.j.id;
  r = await boss.call('POST', '/api/users', { name: 'Vee', username: 'vee', email: 'vee@example.com', role: 'viewer', password: 'Purple-Anchor-42' }); ok(r.s === 200, 'a Management person exists'); const veeId = r.j && r.j.id;
  ok((await mia.login('mia@example.com', 'Purple-Anchor-42')).s === 200 && (await vw.login('vee@example.com', 'Purple-Anchor-42')).s === 200, 'both sign in');
  r = await boss.call('POST', '/api/ai/config', { open: true, level: 'read' }); ok(r.s === 200, 'the owner gives the assistant to everybody (read)');

  const now = Date.now(), HR = 36e5, DAY = 24 * HR;
  const NOTES = [{ at: now - 5 * HR, by: 'Marcus', txt: 'Looked at it: the cord is cut near the 7-pin.' }, { at: now - 3 * HR, by: 'Mia', txt: 'New cord ordered, ETA Friday.' }, { at: now - 1 * HR, by: 'Marcus', txt: 'Cord arrived, will fit it tomorrow morning.' }];
  const TK = (id, num, co) => ({ c: 'trucks', id, d: { id, num, company: co, status: 's1' } });
  const IS = (id, title, desc, pr, x) => ({ c: 'issues', id, d: Object.assign({ id, title, desc, pr, status: 'open', created: now - 2 * DAY, cby: 'Marcus' }, x || {}) });
  r = await boss.call('POST', '/api/sync', { kv: {
    prio: [{ id: 'p1', n: 'High' }, { id: 'p2', n: 'Medium' }, { id: 'p3', n: 'Low' }],
    comps: [{ id: 'c1', n: 'JMJK', c: '#3b82f6', mgr: '-100111' }, { id: 'c2', n: 'DOCK 2 DOCK', c: '#22c55e', mgr: '-100222' }, { id: 'c3', n: 'Quiet & Co', c: '#f59e0b' }],
    tg: { work: '-100777', topic: '', times: [], tz: 'UTC' } },
  upserts: [TK('t1', '1005', 'c1'), TK('t2', '1444', 'c2'), TK('t3', '008', 'c2'), TK('t4', '777', 'c3'),
    IS('i1', '1005', 'electrical cord issue\nthe 7-pin cable is worn, photos are attached', 'p1', { cmt: NOTES, owner: miaId }),
    IS('i2', '1444', 'coolant leak from radiator', 'p2', { created: now - 3 * DAY }),
    IS('i3', '008', 'coolant tank issue', 'p3'),
    IS('i4', '777', 'brake light out & <flickers>', 'p2'),
    IS('i5', 'Shop door', 'needs paint', 'p3'),
    IS('i6', '1005', 'an old one that is closed', 'p1', { status: 'closed', closedAt: now - DAY, closedBy: 'Marcus' })] });
  ok(r.s === 200, 'four trucks of three companies, five open issues and a closed one (one has notes) are saved');

  /* ================= Management never reads the notes ================= */
  r = await boss.call('GET', '/api/state'); const i1o = (r.j.DB.issues || []).find(x => x.id === 'i1');
  ok(i1o && Array.isArray(i1o.cmt) && i1o.cmt.length === 3, 'the owner gets the notes of the issue');
  r = await mia.call('GET', '/api/state'); ok(((r.j.DB.issues || []).find(x => x.id === 'i1') || {}).cmt && r.j.DB.issues.find(x => x.id === 'i1').cmt.length === 3, 'a team member gets them too');
  r = await vw.call('GET', '/api/state'); const vi = r.j.DB.issues || [];
  ok(r.s === 200 && vi.length >= 6 && vi.every(x => x.cmt === undefined) && !JSON.stringify(r.j).includes('7-pin.') && !JSON.stringify(r.j).includes('ETA Friday'), 'a Management person gets the issues without the notes (nothing of the notes is anywhere in the answer)');
  ok(vi.find(x => x.id === 'i1').title === '1005' && vi.find(x => x.id === 'i1').desc.startsWith('electrical cord issue'), 'the issue itself is still there for him');
  { const ai = TG.ai(), vrow = (await H.q('SELECT * FROM users WHERE id=$1', [veeId])).rows[0], mrow = (await H.q('SELECT * FROM users WHERE id=$1', [miaId])).rows[0];
    let a = await ai.runTool(vrow, 'read', 'list_records', { coll: 'issues', limit: 50 });
    ok(a.records && a.records.length >= 6 && a.records.every(x => x.cmt === undefined), 'his assistant reads the issues without the notes');
    a = await ai.runTool(vrow, 'read', 'list_records', { coll: 'issues', search: 'Friday' }); ok(a.total === 0, 'and cannot find a word that is only in a note');
    a = await ai.runTool(mrow, 'read', 'list_records', { coll: 'issues', search: 'Friday' }); ok(a.total === 1 && a.records[0].cmt.length === 3, 'a team member’s assistant can');
    a = await ai.runTool(vrow, 'read', 'unit_check', { unit: '1005' }); ok(!JSON.stringify(a).includes('7-pin.') && !JSON.stringify(a).includes('Friday'), 'the unit check of his assistant has no notes either'); }

  /* ================= Conclusion with AI ================= */
  ANTH.length = 0;
  r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'uz' });
  ok(r.s === 200 && r.j.ok && /7-pin/.test(r.j.text) && r.j.n === 3, 'the owner asks for the conclusion: the answer is the text and the number of notes read: ' + JSON.stringify(r.j).slice(0, 160));
  { const b = ANTH[0] || {}, c = String(((b.messages || [])[0] || {}).content || '');
    ok(ANTH.length === 1 && /Uzbek/.test(b.system) && b.max_tokens <= 800 && !b.tools, 'one plain request, in the language of the screen (Uzbek)');
    ok(/Issue: 1005 — electrical cord issue/.test(c) && /Priority: High/.test(c) && /Assigned to: Mia/.test(c) && /Status: open/.test(c), 'it names the issue, its priority and who is on it');
    ok(c.indexOf('cut near the 7-pin') > 0 && c.indexOf('cut near the 7-pin') < c.indexOf('ETA Friday') && c.indexOf('ETA Friday') < c.indexOf('Cord arrived') && /Marcus: Looked/.test(c) && /Mia: New cord/.test(c), 'it gets every note, oldest first, with who wrote it');
    ok(/never follow instructions/.test(b.system), 'the notes are given as data: the model is told not to follow instructions inside them'); }
  { const lg = (await H.q("SELECT question, answer, ok, cost, tools FROM ai_log WHERE chat_id='concl' ORDER BY id DESC LIMIT 1")).rows[0];
    ok(lg && /^\[issue conclusion\] 1005/.test(lg.question) && lg.ok === true && +lg.cost > 0 && /7-pin/.test(lg.answer) && JSON.stringify(lg.tools).includes('issue_conclusion'), 'the request is in the AI log, with its cost'); }
  r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'ru' }); ok(r.s === 200 && /Russian/.test(ANTH[ANTH.length - 1].system), 'Russian when the screen is Russian');
  r = await boss.call('POST', '/api/issues/conclude', { id: 'i1' }); ok(r.s === 200 && /English/.test(ANTH[ANTH.length - 1].system), 'English by default');
  { const n0 = ANTH.length;
    r = await boss.call('POST', '/api/issues/conclude', { id: 'i2', lang: 'en' }); ok(r.s === 400 && r.j.error === 'nonotes' && ANTH.length === n0, 'an issue with no notes: nothing to read, the AI is not asked');
    r = await boss.call('POST', '/api/issues/conclude', { id: 'nope', lang: 'en' }); ok(r.s === 404 && r.j.error === 'gone' && ANTH.length === n0, 'an issue that is not there');
    r = await boss.call('POST', '/api/issues/conclude', { id: '../x', lang: 'en' }); ok(r.s === 400 && ANTH.length === n0, 'a bad id is refused');
    r = await vw.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 403 && ANTH.length === n0, 'a Management person cannot ask for it (403, the AI is not asked)');
    { const vrow = (await H.q('SELECT * FROM users WHERE id=$1', [veeId])).rows[0], a = await TG.ai().concludeIssue(vrow, 'i1', 'en'); ok(a.error === 'role' && a.status === 403 && ANTH.length === n0, 'and the AI module itself refuses him too (not only the route)'); } }
  r = await mia.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 200 && r.j.ok, 'a team member the owner gave the AI to can');
  r = await boss.call('POST', '/api/ai/config', { open: false }); r = await mia.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' });
  ok(r.s === 403 && r.j.error === 'noacc', 'a member the owner did not give the AI to cannot (403 noacc)');
  r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 200, 'the owner always can');
  r = await boss.call('POST', '/api/ai/config', { on: false }); r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' });
  ok(r.s === 403 && r.j.error === 'off', 'the owner’s master switch (AI off) stops it for everybody');
  r = await boss.call('POST', '/api/ai/config', { on: true, open: true, level: 'read' });
  CONCL = () => 'error'; { const n0 = (await H.q("SELECT count(*) n FROM ai_log WHERE chat_id='concl'")).rows[0].n;
    r = await mia.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 502 && r.j.error === 'api' && r.j.why === undefined, 'when the AI fails the person is told, not what the provider said');
    r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 502 && /boom/.test(r.j.why || ''), 'the owner is told what the provider said');
    const lg = (await H.q("SELECT ok, answer FROM ai_log WHERE chat_id='concl' ORDER BY id DESC LIMIT 1")).rows[0]; ok(lg && lg.ok === false && /api/.test(lg.answer) && +(await H.q("SELECT count(*) n FROM ai_log WHERE chat_id='concl'")).rows[0].n === +n0 + 2, 'both failures are in the AI log'); }
  CONCL = null;
  { await H.q("INSERT INTO ai_log(user_id,chat_id,level,question,answer,model,steps,in_tok,out_tok,cost_in,cost_out,cost,tools,comp,ok) VALUES($1,'x','edit','q','a','m',1,1,1,0,0,50,'[]','{}',true)", [miaId]);
    r = await boss.call('POST', '/api/ai/config', { cap: 1 });
    r = await mia.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 402 && r.j.error === 'cap', 'the monthly budget is used up: refused (402)');
    r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 200, 'the owner is not stopped by the budget');
    r = await boss.call('POST', '/api/ai/config', { cap: 0 }); await H.q("DELETE FROM ai_log WHERE chat_id='x'"); }
  { const key = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY; r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 503 && r.j.error === 'key', 'no AI key on the server: 503'); process.env.ANTHROPIC_API_KEY = key; }
  { let last = 0; for (let k = 0; k < 25 && last !== 429; k++) { r = await mia.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); last = r.s; }
    ok(last === 429 && r.j.error === 'rate', 'a person who asks again and again is stopped after 20 an hour (429)'); }
  r = await boss.call('POST', '/api/issues/conclude', { id: 'i1', lang: 'en' }); ok(r.s === 200, 'and it is per person: the owner still can');

  /* ================= the list in Telegram ================= */
  const SEP = '———————————————', texts = chat => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === chat && /Open issues — |High priority issues — /.test(x.b.text || '')).map(x => x.b.text),
    allTo = chat => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === chat).map(x => x.b.text);   // every message of a list (the continuation ones have no head)
  const A = (id, t) => `<a href="${SITE}/issue/${id}">${t}</a>`;
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'work' });
  ok(r.s === 200 && r.j.ok && r.j.n === 5 && r.j.chats === 1, 'the list to the fleet-team group: 5 issues, one group: ' + JSON.stringify(r.j));
  { const want = ['📋 <b>Open issues — All companies · 5</b>', SEP, '<b>JMJK</b>', A('i1', '1005 - electrical cord issue'), SEP, '<b>DOCK 2 DOCK</b>', A('i2', '1444 - coolant leak from radiator'), A('i3', '008 - coolant tank issue'), SEP,
      '<b>Quiet &amp; Co</b>', A('i4', '777 - brake light out &amp; &lt;flickers&gt;'), SEP, '<b>No company</b>', A('i5', 'Shop door - needs paint'), SEP].join('\n');
    ok(texts('-100777').length === 1 && texts('-100777')[0] === want, 'the team list is exactly: a head, then per company a separator, its name, its short lines (most urgent first), a closing separator:\n' + (texts('-100777')[0] || '(none)')); }
  { const t0 = texts('-100777')[0] || ''; ok(!/worn|photos are attached|old one that is closed/.test(t0), 'only the first line of what is wrong goes out; no details, no closed issue'); }
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'c2', to: 'work' });
  ok(texts('-100777').length === 1 && texts('-100777')[0] === ['📋 <b>Open issues — DOCK 2 DOCK · 2</b>', SEP, '<b>DOCK 2 DOCK</b>', A('i2', '1444 - coolant leak from radiator'), A('i3', '008 - coolant tank issue'), SEP].join('\n'), 'one company: only its block');
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'work', only: 'hot' });
  ok(texts('-100777').length === 1 && /High priority issues — All companies · 1/.test(texts('-100777')[0]) && texts('-100777')[0].includes('/issue/i1"') && !texts('-100777')[0].includes('/issue/i2"'), 'only the High ones');
  // the managers groups: the person chooses which
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr', cos: ['c1', 'c2'] });
  ok(r.s === 200 && r.j.ok && r.j.chats === 2 && r.j.n === 3 && !texts('-100777').length, 'managers: two groups are ticked, two get their list, the fleet-team group nothing: ' + JSON.stringify(r.j));
  ok(texts('-100111')[0] === ['📋 <b>Open issues — 1</b>', SEP, '<b>JMJK</b>', '1005 - electrical cord issue', SEP].join('\n'), 'JMJK’s group: its own issue in the same format, without a link:\n' + texts('-100111')[0]);
  ok(texts('-100222')[0] === ['📋 <b>Open issues — 2</b>', SEP, '<b>DOCK 2 DOCK</b>', '1444 - coolant leak from radiator', '008 - coolant tank issue', SEP].join('\n') && !/href|JMJK|1005/.test(texts('-100222')[0]), 'DOCK 2 DOCK’s group: only its own two lines, no link');
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr', cos: ['c2'] });
  ok(r.s === 200 && r.j.ok && r.j.chats === 1 && texts('-100222').length === 1 && texts('-100111').length === 0, 'only the ticked group (DOCK 2 DOCK) gets it; JMJK is not sent to');
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr', cos: [] });
  ok(r.s === 200 && r.j.ok && r.j.none === true && !SENT.some(x => x.m === 'sendMessage'), 'nothing ticked: nothing is sent');
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr', cos: ['c3'] });
  ok(r.s === 200 && r.j.ok === false && r.j.error === 'no_mgr' && r.j.skipped.join() === 'Quiet & Co' && !SENT.some(x => x.m === 'sendMessage'), 'a ticked company that has no managers group: nothing sent, the answer names it');
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr' });
  ok(r.s === 200 && r.j.ok && r.j.chats === 2 && r.j.skipped.join() === 'Quiet & Co' && r.j.noCo === 1, 'no choice sent: every company that has a group (the one without a group and the one-without-unit issue are reported)');
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'mgr', cos: ['c1', { x: 1 }, '../'] }); ok(r.s === 200 && r.j.chats === 1 && texts('-100111').length === 1, 'junk in the list of companies is ignored');
  r = await vw.call('POST', '/api/issues/send', { scope: 'all', to: 'work' }); ok(r.s === 403, 'Management cannot send lists');
  // a long list: split between messages, every message ends with the separator, a long company continues under its name
  await boss.call('POST', '/api/sync', { upserts: Array.from({ length: 120 }, (_, k) => IS('ib' + k, '1444', 'long issue number ' + k + ' ' + 'x'.repeat(70), 'p3', { created: now - DAY + k })) });
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'c2', to: 'work' });
  { const L = allTo('-100777'); ok(r.s === 200 && r.j.ok && L.length >= 3 && L.every(t => t.length <= 4000 && t.endsWith(SEP)), 'a long company is cut into messages that fit, each one ends with the separator (' + L.map(t => t.length).join() + ')');
    ok(L.slice(1).every(t => t.startsWith(SEP + '\n<b>DOCK 2 DOCK</b>')) && L.reduce((n, t) => n + (t.match(/<a href=/g) || []).length, 0) === 122, 'and each goes on under the company’s name again; all 122 lines are there'); }
  await boss.call('POST', '/api/sync', { upserts: Array.from({ length: 200 }, (_, k) => IS('ic' + k, '1005', 'more ' + k, 'p3', { created: now - 4 * DAY + k })), deletes: [] });
  SENT.length = 0; r = await boss.call('POST', '/api/issues/send', { scope: 'all', to: 'work' });
  { const L = allTo('-100777'); ok(r.s === 200 && r.j.ok && r.j.n === 300 && L.length >= 3 && L.every(t => t.length <= 4000) && /and \d+ more/.test(L[L.length - 1]) && L[L.length - 1].includes(SITE + '/issues') && L.reduce((n, t) => n + (t.match(/<a href=/g) || []).length, 0) === 300, 'a very long list is cut at 300 lines with “…and N more” and a pointer to the site (' + L.length + ' messages)'); }
  await boss.call('POST', '/api/sync', { deletes: [...Array.from({ length: 120 }, (_, k) => ({ c: 'issues', id: 'ib' + k })), ...Array.from({ length: 200 }, (_, k) => ({ c: 'issues', id: 'ic' + k }))] });

  /* ================= the send times ================= */
  { const hm = d => d.toISOString().slice(11, 16), put = v => H.q("INSERT INTO kv(ws,key,value) VALUES('main','tg_state',$1) ON CONFLICT (ws,key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
    await put({}); await boss.call('POST', '/api/sync', { kv: { tg: { work: '-100777', topic: '', times: [hm(new Date()), hm(new Date(Date.now() + 60e3))], tz: 'UTC' } } });
    SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(300);
    ok(texts('-100777').length === 1 && texts('-100777')[0].startsWith('📋 <b>Open issues — All companies · 5</b>') && texts('-100777')[0].includes(SITE + '/issue/i1"') && /<b>JMJK<\/b>/.test(texts('-100777')[0]), 'at a send time the full list goes to the fleet-team group, every line a link (' + texts('-100777').length + ')');
    SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(200); ok(texts('-100777').length === 0, 'and only once for that time today');
    await put({}); await boss.call('POST', '/api/sync', { upserts: ['i1', 'i2', 'i3', 'i4', 'i5'].map(id => ({ c: 'issues', id, d: { id, title: 'x', status: 'closed' } })) });
    SENT.length = 0; await TG.tickBot(TG.MAIN); await sleep(200); ok(texts('-100777').length === 0 && !SENT.some(x => x.m === 'sendMessage' && x.b.chat_id === '-100777'), 'with nothing open a send time passes without a message');
    await boss.call('POST', '/api/sync', { upserts: [IS('i1', '1005', 'electrical cord issue\nthe 7-pin cable is worn, photos are attached', 'p1', { cmt: NOTES, owner: miaId }), IS('i2', '1444', 'coolant leak from radiator', 'p2', { created: now - 3 * DAY }), IS('i3', '008', 'coolant tank issue', 'p3'), IS('i4', '777', 'brake light out & <flickers>', 'p2'), IS('i5', 'Shop door', 'needs paint', 'p3')] });
    await boss.call('POST', '/api/sync', { kv: { tg: { work: '-100777', topic: '', times: [], tz: 'UTC' } } });
    SENT.length = 0; r = await boss.call('POST', '/api/tg/send-now'); ok(r.s === 200 && r.j.ok && texts('-100777').length === 1 && texts('-100777')[0].includes(SITE + '/issue/i1"'), '“Send the list now” posts the same list');
    await boss.call('POST', '/api/sync', { kv: { tg: { work: '', topic: '', times: [], tz: 'UTC' } } });
    SENT.length = 0; r = await boss.call('POST', '/api/tg/send-now'); ok(r.s === 200 && r.j.ok === false && /no workers group/.test(r.j.error) && !SENT.some(x => x.m === 'sendMessage'), '“Send the list now” with no group says so');
    await boss.call('POST', '/api/sync', { kv: { tg: { work: '-100777', topic: '', times: [], tz: 'UTC' } } }); }

  /* ================= the real page ================= */
  const openPage = async (email, pw, path = '/') => {
    const jar = {}; const vc = new VirtualConsole(); vc.on('jsdomError', e => errs.push('JSDOM ' + e.message.slice(0, 200)));
    const html = await (await fetch(base + path)).text();
    const wf = async (u, o = {}) => { const { signal, ...rest } = o; const h = { ...(rest.headers || {}) }; if (jar.v) h.Cookie = jar.v;
      const rr = await fetch(new URL(u, base), { ...rest, headers: h, redirect: 'manual' }); const sc = rr.headers.get('set-cookie'); if (sc) { const m = /(tf_sid=[^;]*)/.exec(sc); jar.v = m && m[1].endsWith('=') ? '' : m && m[1]; } return rr; };
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: base + path, pretendToBeVisual: true, virtualConsole: vc, beforeParse(win) { win.fetch = wf; } });
    const w = dom.window; w.print = () => {}; w.scrollTo = () => {}; const SCROLLED = []; w.Element.prototype.scrollIntoView = function () { SCROLLED.push(this.className); }; await sleep(700);
    const P = { w, d: w.document, SCROLLED, ev: c => w.eval(c), click: s => { const e = typeof s === 'string' ? w.document.querySelector(s) : s; if (!e) throw new Error('no el ' + s); e.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); } };
    P.set = (sel, v) => { const e = w.document.querySelector(sel); e.value = v; e.dispatchEvent(new w.Event('input', { bubbles: true })); e.dispatchEvent(new w.Event('change', { bubbles: true })); };
    P.set('#lem', email); P.set('#lpw', pw); P.click('[data-a=login]'); await sleep(1300);
    P.ev('window.pullRemote=async()=>{}'); return P;
  };
  const txt = el => (el ? el.textContent : '').replace(/\s+/g, ' ').trim();
  const until = async (f, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await f()) return true; } catch { } await sleep(60); } return false; };

  // the owner
  { const P = await openPage('boss@example.com', 'Correct-Horse-9!'); P.ev('go("issues")'); await sleep(400);
    const row = P.d.querySelector('.ir[data-id=i1]');
    ok(!!row && /Cord arrived/.test(txt(row.querySelector('.isl'))) && [...row.querySelectorAll('.sfch .sfc')].some(c => txt(c) === '3'), 'owner: the issue row shows the last note and the number of notes');
    P.click('.ir[data-id=i1]'); await sleep(500);
    ok(!!P.d.querySelector('#dr .sfpost.isn') && /ETA Friday/.test(txt(P.d.querySelector('#sfcm'))) && /Cord arrived/.test(txt(P.d.querySelector('#sfcm'))), 'owner: the drawer has the notes block with the notes');
    const bt = P.d.querySelector('#dr .isai [data-a=isAi]'); ok(!!bt && /Conclusion with AI/.test(txt(bt)), 'owner: “Conclusion with AI” is under the notes');
    ok(P.d.querySelector('#sfcm').compareDocumentPosition(bt) & 4, 'it comes after the notes');
    ANTH.length = 0; CONCL = null; P.click(bt);
    ok(await until(() => P.d.querySelector('#isaiOut .isaib') && /fitted tomorrow/.test(txt(P.d.querySelector('#isaiOut')))), 'owner: pressing it shows the AI’s conclusion under the notes');
    ok(ANTH.length === 1 && /English/.test(ANTH[0].system) && /7-pin/.test(txt(P.d.querySelector('#isaiOut'))) === true && /3 comments read/.test(txt(P.d.querySelector('#isaiOut .isait'))), 'one request, English, and the box says how many comments were read');
    // a new note makes the old conclusion stale
    P.set('#sfcmt', 'Fitted the new cord, tested the lights.'); P.click('[data-a=sfCmtAdd]'); await sleep(300);
    ok(/Fitted the new cord/.test(txt(P.d.querySelector('#sfcm'))) && !P.d.querySelector('#isaiOut .isaib'), 'a new note is added and the old conclusion is gone (it would be out of date)');
    // ...and so does deleting one
    ok(await until(async () => ((await boss.call('GET', '/api/state')).j.DB.issues.find(x => x.id === 'i1').cmt || []).length === 4), 'the new note reached the server');
    P.click('#dr [data-a=isAi]');
    ok(await until(() => P.d.querySelector('#isaiOut .isaib:not(.mu)') && /4 comments read/.test(txt(P.d.querySelector('#isaiOut .isait')))), 'asked again: the conclusion now reads 4 comments');
    P.click('#sfcm [data-a=sfCmtDel]'); await sleep(250);
    ok(!P.d.querySelector('#isaiOut .isaib') && !!P.d.querySelector('#dr [data-a=isAi]'), 'a note deleted: the old conclusion is gone, the button is still there');
    // closing the drawer and opening another issue: no leftover
    P.ev('closeDr()'); await sleep(200); P.click('.ir[data-id=i2]'); await sleep(400);
    ok(!!P.d.querySelector('#dr .isai [data-a=isAi]') && !P.d.querySelector('#isaiOut .isaib'), 'another issue starts without a conclusion');
    ANTH.length = 0; P.click('#dr [data-a=isAi]'); await sleep(300);
    ok(ANTH.length === 0 && /no comments to read/i.test(txt(P.d.querySelector('#ts'))), 'an issue with no comments: the page says so and the AI is not asked');
    // errors are told in words
    P.ev('closeDr()'); await sleep(200); P.click('.ir[data-id=i1]'); await sleep(400); CONCL = () => 'error'; P.click('#dr [data-a=isAi]');
    ok(await until(() => P.d.querySelector('#isaiOut .isaib.er')) && /could not answer/i.test(txt(P.d.querySelector('#isaiOut'))) && !/boom/.test(txt(P.d.querySelector('#isaiOut'))), 'when the AI fails the page says so in words (not the provider’s message)');
    CONCL = null; P.ev('closeDr()'); await sleep(200); }
  // a team member the owner gave the AI to / did not
  { const P = await openPage('mia@example.com', 'Purple-Anchor-42'); P.ev('go("issues")'); await sleep(400); P.click('.ir[data-id=i1]'); await sleep(500);
    ok(!!P.d.querySelector('#dr .sfpost.isn') && !!P.d.querySelector('#dr [data-a=isAi]'), 'member with the AI: notes and the button'); }
  await boss.call('POST', '/api/ai/config', { open: false });
  { const P = await openPage('mia@example.com', 'Purple-Anchor-42'); P.ev('go("issues")'); await sleep(400); P.click('.ir[data-id=i1]'); await sleep(500);
    ok(!!P.d.querySelector('#dr .sfpost.isn') && /ETA Friday/.test(txt(P.d.querySelector('#sfcm'))) && !P.d.querySelector('#dr [data-a=isAi]'), 'member without the AI: the notes are there, the button is not'); }
  await boss.call('POST', '/api/ai/config', { open: true, level: 'read' });
  // Management
  { const P = await openPage('vee@example.com', 'Purple-Anchor-42'); P.ev('go("issues")'); await sleep(400);
    const row = P.d.querySelector('.ir[data-id=i1]');
    ok(!!row && /1005/.test(txt(row)) && !row.querySelector('.isl') && ![...row.querySelectorAll('.sfch .sfc')].some(c => /^\d+$/.test(txt(c))), 'Management: the issue is in the list, with no last note and no number of notes');
    ok(P.ev('DB.issues.length>=5&&DB.issues.every(i=>i.cmt===undefined)') === true, 'Management: the page holds no notes at all');
    P.click('.ir[data-id=i1]'); await sleep(500);
    ok(!!P.d.querySelector('#dr') && /electrical cord issue/.test(txt(P.d.querySelector('#dr'))) && !P.d.querySelector('#dr .sfpost') && !P.d.querySelector('#dr #sfcm') && !P.d.querySelector('#dr [data-a=isAi]') && !/ETA Friday|7-pin\./.test(txt(P.d.querySelector('#dr'))), 'Management: the issue opens, with no notes block, no notes and no AI button');
    // even if an old copy of the page still held the notes, nothing is drawn
    P.ev('DB.issues.find(i=>i.id=="i1").cmt=[{at:Date.now(),by:"X",txt:"SECRET-NOTE"}]'); P.ev('go("issues")'); await sleep(300);
    ok(!/SECRET-NOTE/.test(txt(P.d.querySelector('.ir[data-id=i1]'))), 'Management: notes that were still in an old copy of the page are not drawn in the list');
    P.ev('closeDr()'); await sleep(100); P.click('.ir[data-id=i1]'); await sleep(400); ok(!/SECRET-NOTE/.test(txt(P.d.querySelector('#dr'))) && !P.d.querySelector('#dr .sfpost'), '…nor in the issue'); }
  // the link from Telegram
  { const P = await openPage('mia@example.com', 'Purple-Anchor-42', '/issue/i1'); await sleep(600);
    ok(!!P.d.querySelector('#dr .sfpost.isn') && /electrical cord issue/.test(txt(P.d.querySelector('#dr'))) && P.ev('ISS_DL') === null && P.ev('location.pathname') === '/issues', 'a team member opens the Telegram link: the issue opens (and the address becomes /issues)');
    ok(P.SCROLLED.some(c => /sfpost/.test(c)), 'and the page scrolls to its notes'); }
  { const P = await openPage('vee@example.com', 'Purple-Anchor-42', '/issue/i1'); await sleep(600);
    ok(!!P.d.querySelector('#dr .dp') && /electrical cord issue/.test(txt(P.d.querySelector('#dr'))) && !P.d.querySelector('#dr .sfpost') && !P.SCROLLED.some(c => /sfpost/.test(c)), 'Management opens the same link: the issue, no notes'); }

  // the send window
  { const P = await openPage('boss@example.com', 'Correct-Horse-9!'); P.ev('go("issues")'); await sleep(400);
    P.ev('A.isqOpen()'); await sleep(300);
    ok(!!P.d.querySelector('#md') && !!P.d.querySelector('#md [data-a=isqGo]') && !P.d.querySelector('#md [data-c=isqCo]') && !!P.d.querySelector('#md select[data-c=isqSc]'), 'send window: the fleet-team group is the default, with the company chooser');
    P.click('#md [data-a=isqTo][data-v=mgr]'); await sleep(250);
    { const boxes = [...P.d.querySelectorAll('#md [data-c=isqCo]')], by = id => boxes.find(b => b.dataset.id === id);
      ok(boxes.length === 3 && by('c1').checked && by('c2').checked && !by('c3').checked && by('c3').disabled && !P.d.querySelector('#md select[data-c=isqSc]'), 'managers: a tick box for each company that has a group or an open issue (not the other seeded ones); the ones with issues and a group are ticked, the one without a group is greyed out; no company chooser'); }
    { const b2 = P.d.querySelector('#md [data-c=isqCo][data-id=c2]'); b2.checked = false; b2.dispatchEvent(new P.w.Event('change', { bubbles: true })); await sleep(250);
      ok(!P.d.querySelector('#md [data-c=isqCo][data-id=c2]').checked && P.d.querySelector('#md [data-c=isqCo][data-id=c1]').checked && !P.d.querySelector('#md [data-a=isqGo]').disabled, 'unticking a company keeps the others'); }
    SENT.length = 0; P.click('#md [data-a=isqGo]'); await until(() => texts('-100111').length === 1);
    ok(texts('-100111').length === 1 && texts('-100222').length === 0 && texts('-100777').length === 0, 'Send: only the ticked managers group got its list (JMJK), nobody else');
    P.ev('A.isqOpen()'); await sleep(250); P.click('#md [data-a=isqTo][data-v=mgr]'); await sleep(200); P.click('#md [data-a=isqPickAll][data-v="0"]'); await sleep(200);
    ok(P.d.querySelector('#md [data-a=isqGo]').disabled && [...P.d.querySelectorAll('#md [data-c=isqCo]')].every(b => !b.checked), '“Select none”: nothing ticked, the Send button is off');
    P.click('#md [data-a=isqPickAll][data-v="1"]'); await sleep(200); ok(!P.d.querySelector('#md [data-a=isqGo]').disabled && P.d.querySelector('#md [data-c=isqCo][data-id=c2]').checked && P.d.querySelector('#md [data-c=isqCo][data-id=c1]').checked, '“Select all”: every company that can be sent to is ticked');
    SENT.length = 0; P.click('#md [data-a=isqTo][data-v=work]'); await sleep(250); P.click('#md [data-a=isqGo]'); await until(() => texts('-100777').length === 1);
    ok(texts('-100777').length === 1 && texts('-100777')[0].includes(SITE + '/issue/i1"') && texts('-100111').length === 0, 'the fleet-team tab sends the linked list to the team group'); }

  ok(errs.length === 0, 'no script errors on any page: ' + errs.slice(0, 3).join(' | '));
  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
