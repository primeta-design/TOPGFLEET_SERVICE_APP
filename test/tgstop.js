'use strict';
// The Telegram assistant can be stopped.
//  · while it works on a long question, "/stop" (and /cancel, and the plain words stop / cancel / to'xta / bekor / стоп …) cancels that answer: the request to the model is aborted,
//    the person is told, nothing else is sent, the chat stays linked and the next question works
//  · a second message while it works gets "One moment…" and says to just tell it to stop (no command to remember)
//  · "stop" in any other wording or language ("that is enough, forget it", "bo'ldi yetar", "хватит уже") is understood too: the model reads a short message while it works (one small request);
//    "stop that, but tell me X instead" stops it and goes on with X; when the model cannot be asked, a stop word inside a short message counts
//  · what the assistant had already saved before the stop stays, and it says so
//  · "/stop" used to UNLINK the chat — that is "/unlink" now; "/stop" with nothing running only says so
// Fake Telegram + fake Anthropic API (no network): nothing is ever posted to a real chat.
const SENT = [], ANTH = [], STOPQ = []; const realFetch = global.fetch;
let VERDICT = null;   // what the fake model answers when it is asked "is this message a stop?": message -> { stop, more } | 'error' | 'nothing'
let PLAN = null, ABORT_DELAY = 0;   // PLAN: what the fake model does next: (request body) -> { content, stop_reason } or 'hang' (answers only after 20 s, unless the request is cancelled)
global.fetch = (u, o) => {
  const url = String(u);
  if (url.startsWith('https://api.anthropic.com/')) {
    const b = JSON.parse(o.body);
    if (b.tool_choice && b.tool_choice.name === 'stop_verdict') {   // the small "is this message a stop?" request: kept apart from the answers
      const c = String(b.messages[0].content), m = /NEW message:\n"""\n([^]*?)\n"""$/.exec(c), q = /working on this request:\n"""\n([^]*?)\n"""/.exec(c);
      STOPQ.push({ b, msg: m ? m[1] : '', doing: q ? q[1] : '' });
      const v = VERDICT ? VERDICT(m ? m[1] : '') : { stop: false };
      if (v === 'error') return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) });
      if (v === 'nothing') return Promise.resolve({ ok: true, status: 200, json: async () => ({ usage: { input_tokens: 10, output_tokens: 2 }, content: [{ type: 'text', text: 'hmm' }], stop_reason: 'end_turn' }) });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ usage: { input_tokens: 300, output_tokens: 20 }, content: [{ type: 'tool_use', id: 'tuV' + STOPQ.length, name: 'stop_verdict', input: v }], stop_reason: 'tool_use' }) });
    }
    const rec = { b, signal: o.signal }; ANTH.push(rec);
    const out = PLAN ? PLAN(b) : { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' };
    if (out === 'hang') return new Promise((res, rej) => {
      const t = setTimeout(() => res({ ok: true, status: 200, json: async () => ({ usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: 'text', text: 'LATE ANSWER' }], stop_reason: 'end_turn' }) }), 20000);
      const cut = () => { clearTimeout(t); setTimeout(() => rej((o.signal && o.signal.reason) || new Error('aborted')), ABORT_DELAY); };   // like fetch does with a cancelled AbortSignal
      if (o.signal) { if (o.signal.aborted) cut(); else o.signal.addEventListener('abort', cut, { once: true }); }
    });
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ usage: { input_tokens: 500, output_tokens: 50 }, ...out }) });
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
  H = await require('./_h').boot(54371, { TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_WEBHOOK_SECRET: 'hooksecret-hooksecret-1234567890', OPS_OFF: '1' }); const { ok, sleep } = H;
  process.env.ANTHROPIC_API_KEY = 'sk-test'; process.env.AI_STOP_RATE = '50';
  const SEC = { 'X-Telegram-Bot-Api-Secret-Token': 'hooksecret-hooksecret-1234567890' };
  const until = async (f, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await f()) return true; } catch { } await sleep(40); } return false; };
  const boss = H.client(); let r = await boss.login(); ok(r.s === 200, 'owner signs in');
  const owner = (await H.q('SELECT * FROM users WHERE is_owner')).rows[0];
  r = await boss.call('POST', '/api/sync', { kv: { comps: [{ id: 'c1', n: 'Alpha Freight' }] }, upserts: [{ c: 'trucks', id: 't1', d: { id: 't1', num: '1203', company: 'c1', status: 's1' } }] }); ok(r.s === 200, 'a truck exists');
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('7001',$1,false)", [owner.id]);
  const linked = async () => +(await H.q("SELECT count(*) n FROM tg_chats WHERE chat_id='7001'")).rows[0].n === 1;
  const say = text => boss.call('POST', '/tg/hook', { update_id: Math.floor(Math.random() * 1e9), message: { message_id: 1, date: Math.floor(Date.now() / 1000), text, chat: { id: 7001, type: 'private' }, from: { id: 7001, first_name: 'Boss' } } }, { headers: SEC });
  const texts = () => SENT.filter(x => x.m === 'sendMessage').map(x => String(x.b.text || ''));
  const lastText = () => texts().slice(-1)[0] || '';
  const reset = () => { SENT.length = 0; ANTH.length = 0; STOPQ.length = 0; };
  const sayTo = (chat, text) => boss.call('POST', '/tg/hook', { update_id: Math.floor(Math.random() * 1e9), message: { message_id: 1, date: Math.floor(Date.now() / 1000), text, chat: { id: chat, type: 'private' }, from: { id: chat, first_name: 'Boss' } } }, { headers: SEC });
  const textsTo = chat => SENT.filter(x => x.m === 'sendMessage' && String(x.b.chat_id) === String(chat)).map(x => String(x.b.text || ''));
  const HANG = () => 'hang', HELLO = () => ({ content: [{ type: 'text', text: 'Hello owner' }], stop_reason: 'end_turn' });
  // starts a question the fake model never answers by itself
  const startLong = async q => { PLAN = HANG; reset(); await say(q); return until(() => ANTH.length === 1); };
  const stopped = () => texts().some(t => /Stopped/.test(t));

  /* ---- the help text ---- */
  await say('/help'); await until(() => /assistant/.test(lastText()));
  ok(/\/stop — stop/.test(lastText()) && /\/unlink — unlink this chat/.test(lastText()), '/help: /stop stops the answer, /unlink unlinks the chat (' + lastText().replace(/\n/g, ' | ').slice(-110) + ')');

  /* ---- /stop with nothing running ---- */
  reset(); await say('/stop'); await until(() => texts().length >= 1);
  ok(/Nothing is running/.test(lastText()) && /\/unlink/.test(lastText()), '/stop with nothing running says so and tells how to unlink');
  ok(await linked(), 'and the chat stays linked (this used to unlink it)');
  ok(ANTH.length === 0, 'and the model was not asked anything');

  /* ---- a long question, a second message, then /stop ---- */
  ok(await startLong('What kind of issues were resolved today in ESL company?'), 'a long question: the model is working on it');
  ok(!ANTH[0].signal.aborted, 'its request is still open');
  await say('damn what are you doing?'); await until(() => /One moment/.test(lastText()));
  ok(/One moment/.test(lastText()) && /tell me to stop/.test(lastText()) && !/\/stop/.test(lastText()) && ANTH.length === 1, 'a second message while it works: "One moment…" and it says to just tell it to stop (no command to remember); the question is not asked again (' + lastText() + ')');
  ok(STOPQ.length === 1 && /damn what are you doing/.test(STOPQ[0].msg) && /ESL company/.test(STOPQ[0].doing), 'the model was asked once whether that message is a stop — it saw the message and the question being worked on');
  SENT.length = 0;
  await say('/stop'); await until(stopped);
  ok(stopped() && ANTH[0].signal.aborted, '/stop: the person is told and the request to the model is cancelled');
  ok(await linked(), 'the chat is still linked');
  await sleep(500);
  ok(!texts().some(t => /went wrong|LATE ANSWER|Unlinked/.test(t)) && texts().length === 1, 'and nothing else is sent: no "something went wrong", no late answer (' + texts().join(' | ').slice(0, 120) + ')');
  PLAN = HELLO; reset();
  await say('hello again'); await until(() => texts().some(t => /Hello owner/.test(t)));
  ok(texts().some(t => /Hello owner/.test(t)), 'afterwards the next question is answered as usual');
  { const h = JSON.stringify(ANTH[0].b.messages); ok(/What kind of issues were resolved today in ESL/.test(h) && /stopped/i.test(h), 'the model sees in the history that the earlier question was stopped'); }

  /* ---- the plain words ---- */
  for (const w of ['stop', 'Cancel!', 'to\'xta', 'toʻxta', 'Стоп', 'bekor qil', 'Stop it.']) {
    ok(await startLong('a long question before ' + w), 'a long question runs (' + w + ')');
    await say(w); await until(stopped);
    ok(stopped() && ANTH[0].signal.aborted, 'the word "' + w + '" stops it too');
    ok(STOPQ.length === 0, 'and at once: nobody was asked (' + w + ')');
    await sleep(350);
  }
  // an ordinary sentence with the word in it is not a stop
  ok(await startLong('why did truck 1203 stop at the shop?'), 'a long question runs (a sentence with "stop" in it)');
  await say('stop the report for 1203 and do it again later'); await until(() => /One moment/.test(lastText()));
  ok(/One moment/.test(lastText()) && !ANTH[0].signal.aborted && !stopped() && STOPQ.length === 1, 'a sentence that only contains "stop" (the model says it is not a stop) does not stop it');
  await say('/cancel'); await until(stopped);
  ok(stopped() && ANTH[0].signal.aborted, '/cancel stops it as well');
  await sleep(350);
  // when nothing runs, the plain word "cancel" is just a message for the assistant (it may be the answer to a question of its own)
  PLAN = HELLO; reset(); await say('cancel'); await until(() => texts().some(t => /Hello owner/.test(t)));
  ok(ANTH.length === 1 && texts().some(t => /Hello owner/.test(t)) && !stopped(), 'the word "cancel" with nothing running goes to the assistant as an ordinary message');

  /* ---- the next message right after /stop, while the old answer is still being cut off ---- */
  ABORT_DELAY = 700;
  ok(await startLong('another long question'), 'a long question runs (slow to cut off)');
  await say('/stop'); await until(stopped);
  PLAN = HELLO; SENT.length = 0; await say('hello now'); await until(() => texts().length >= 1);
  ok(/stopping/i.test(lastText()) && !/Hello owner/.test(lastText()), 'a message right after /stop is told it is still stopping, not "still working" (' + lastText() + ')');
  ok(STOPQ.length === 0, 'and the model is not asked about it (it is being stopped already)');
  await sleep(1100); SENT.length = 0; await say('hello now'); await until(() => texts().some(t => /Hello owner/.test(t)));
  ok(texts().some(t => /Hello owner/.test(t)), 'a moment later the chat is free again');
  ABORT_DELAY = 0;

  /* ---- what was saved before the stop stays, and it is said ---- */
  { let n = 0; PLAN = () => ++n === 1 ? { content: [{ type: 'tool_use', id: 'tuS', name: 'save_record', input: { coll: 'trucks', id: 't1', data: { notes: 'saved before the stop' } } }], stop_reason: 'tool_use' } : 'hang'; }
  reset(); await say('please put a note on 1203 and then check everything else'); await until(() => ANTH.length === 2);
  await say('/stop'); await until(() => texts().some(t => /already/i.test(t)));
  ok(stopped() && texts().some(t => /already done[^]*save record/i.test(t)), 'it says what it had already changed before it stopped (' + texts().join(' | ').slice(0, 160) + ')');
  { const t1 = (await H.q("SELECT data FROM records WHERE coll='trucks' AND id='t1'")).rows[0]; ok(t1 && t1.data.notes === 'saved before the stop', 'and that change is on the site'); }
  { const lg = (await H.q("SELECT answer, ok, tools FROM ai_log ORDER BY id DESC LIMIT 1")).rows[0]; ok(lg && /Stopped/.test(lg.answer) && lg.ok === true && JSON.stringify(lg.tools).includes('save_record'), 'the stopped run is in the AI log (with its tools)'); }
  await sleep(300);

  /* ---- any wording: a short message while it works is read by the model ---- */
  VERDICT = m => /enough|forget|bo.ldi|хватит|not needed|stop that/i.test(m) ? { stop: true, more: /instead|but/i.test(m) } : { stop: false };
  ok(await startLong('What kind of issues were resolved today in ESL company?'), 'a long question runs (any wording)');
  await say('ok that is enough, forget it'); await until(stopped);
  ok(stopped() && ANTH[0].signal.aborted && STOPQ.length === 1, 'a message that is not a stop word but means stop ("that is enough, forget it") stops it — the model was asked once');
  ok(STOPQ[0].b.tool_choice.name === 'stop_verdict' && STOPQ[0].b.max_tokens <= 100 && STOPQ[0].b.tools.length === 1, 'it is one small request: a forced yes/no tool and a few tokens');
  ok(await linked(), 'the chat is still linked');
  await sleep(400);
  ok(texts().length === 1 && /Stopped/.test(lastText()), 'and only "Stopped" was sent (' + texts().join(' | ').slice(0, 100) + ')');
  { const lg = (await H.q("SELECT question, answer, ok, cost FROM ai_log WHERE chat_id='stop' ORDER BY id DESC LIMIT 1")).rows[0]; ok(lg && /^\[stop check\] ok that is enough/.test(lg.question) && lg.ok === true && +lg.cost > 0 && /"stop":true/.test(lg.answer), 'the check is in the AI log, with its cost'); }
  for (const w of ['bo\'ldi yetar endi', 'хватит уже, не надо']) {
    ok(await startLong('a long question before ' + w), 'a long question runs (' + w + ')');
    await say(w); await until(stopped);
    ok(stopped() && ANTH[0].signal.aborted && STOPQ.length === 1, 'in another language: "' + w + '" stops it');
    await sleep(350);
  }
  // a correction, a complaint, thanks: not a stop
  ok(await startLong('another long question'), 'a long question runs (not a stop)');
  await say('no u are not in ESL group chat, how u are gonna find ?'); await until(() => /One moment/.test(lastText()));
  ok(/One moment/.test(lastText()) && !ANTH[0].signal.aborted && !stopped() && STOPQ.length === 1, 'a correction or a complaint that does not ask to stop is not a stop: "One moment…", the work goes on');
  await say('thanks'); await until(() => texts().filter(t => /One moment/.test(t)).length === 2);
  ok(!ANTH[0].signal.aborted && !stopped() && STOPQ.length === 2, 'neither is "thanks"');
  // long messages are not stops: the model is not even asked
  await say('Please also check these trucks and report back when you are done: ' + '1203, '.repeat(60)); await until(() => texts().filter(t => /One moment/.test(t)).length === 3);
  ok(STOPQ.length === 2 && !ANTH[0].signal.aborted, 'a long message is never taken for a stop, and the model is not asked about it');
  await say('/stop'); await until(stopped); await sleep(350);
  // stop + something new
  ok(await startLong('a long question before the new one'), 'a long question runs (stop and something new)');
  PLAN = () => ANTH.length === 1 ? 'hang' : { content: [{ type: 'text', text: 'Hello owner' }], stop_reason: 'end_turn' };
  await say('stop that, but tell me how many trucks we have instead'); await until(() => texts().some(t => /Hello owner/.test(t)));
  ok(ANTH.length === 2 && ANTH[0].signal.aborted, 'one message that stops it AND asks for something new: the old answer is cut off');
  ok(texts().some(t => /Stopped — now on your new message/.test(t)) && texts().some(t => /Hello owner/.test(t)), 'the person is told, and the new request is answered');
  ok(/how many trucks we have instead/.test(JSON.stringify(ANTH[1].b.messages)), 'the model got the new request');
  ok(!texts().some(t => /went wrong|LATE ANSWER|One moment|Still stopping/.test(t)), 'with nothing else in between (no "One moment", no error)');
  await sleep(300);
  // nothing running: "that is enough" is just a message for the assistant, and nobody is asked
  PLAN = HELLO; reset(); await say('that is enough'); await until(() => texts().some(t => /Hello owner/.test(t)));
  ok(STOPQ.length === 0 && ANTH.length === 1 && !stopped(), 'with nothing running, "that is enough" goes to the assistant as an ordinary message');

  /* ---- when the model cannot be asked: a stop word in a short message still counts ---- */
  VERDICT = () => 'error';
  ok(await startLong('a long question, the check will fail'), 'a long question runs (the check fails)');
  await say('what are you doing'); await until(() => /One moment/.test(lastText()));
  ok(!ANTH[0].signal.aborted && !stopped(), 'a short message without a stop word is not a stop');
  await say('don\'t stop, keep going please'); await until(() => texts().filter(t => /One moment/.test(t)).length === 2);
  ok(!ANTH[0].signal.aborted && !stopped(), '"don\'t stop" is not a stop either');
  await say('ok stop now'); await until(stopped);
  ok(stopped() && ANTH[0].signal.aborted && STOPQ.length === 3, 'but "ok stop now" is (the model could not be asked, so the word counts)');
  await sleep(350);
  VERDICT = () => 'nothing';
  ok(await startLong('a long question, the check gives no verdict'), 'a long question runs (the check gives no verdict)');
  await say('ok cancel it now'); await until(stopped);
  ok(stopped() && ANTH[0].signal.aborted, 'the same when the model answers without a verdict');
  await sleep(350);
  VERDICT = null;

  /* ---- a person who keeps writing while it works is not allowed to run up the bill ---- */
  await H.q("INSERT INTO tg_chats(chat_id,user_id,digest) VALUES('7002',$1,false)", [owner.id]);
  process.env.AI_STOP_RATE = '2';
  PLAN = HANG; reset(); await sayTo(7002, 'a long question in the second chat'); await until(() => ANTH.length === 1);
  for (const w of ['hmm one', 'hmm two', 'hmm three']) { await sayTo(7002, w); await until(() => textsTo(7002).filter(t => /One moment/.test(t)).length === ['hmm one', 'hmm two', 'hmm three'].indexOf(w) + 1); }
  ok(STOPQ.length === 2 && textsTo(7002).filter(t => /One moment/.test(t)).length === 3, 'after the limit the model is not asked again (2 asks, 3 answers "One moment…")');
  await sayTo(7002, 'ok stop now'); await until(() => textsTo(7002).some(t => /Stopped/.test(t)));
  ok(ANTH[0].signal.aborted && STOPQ.length === 2, 'and past the limit a short message with a stop word still stops it');
  process.env.AI_STOP_RATE = '50'; await sleep(350);

  /* ---- /unlink ---- */
  PLAN = HELLO; reset(); await say('/unlink'); await until(() => /Unlinked/.test(lastText()));
  ok(/Unlinked/.test(lastText()) && !(await linked()), '/unlink unlinks the chat');
  reset(); await say('hello'); await sleep(500);
  ok(texts().length === 0 && ANTH.length === 0, 'an unlinked chat gets no answer, as before');

  await H.finish();
})().catch(async e => { console.error(e); if (H) { H.ok(false, 'the test stopped on an error: ' + (e && e.message)); await H.finish(); } else process.exit(1); });
