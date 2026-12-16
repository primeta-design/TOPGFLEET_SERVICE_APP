'use strict';
// A Google Maps short link (maps.app.goo.gl/… or goo.gl/maps/…) says nothing by itself. The server follows it (a few hops, Google hosts only,
// https only) and gives back the long address, which holds the place name and its position.
const START = h => h === 'maps.app.goo.gl' || h === 'goo.gl';
const GOOGLE = h => START(h) || /^(www\.|maps\.)?google\.[a-z.]{2,6}$/.test(h);
const MAPS = u => /^https:\/\/((www|maps)\.)?google\.[a-z.]{2,6}\/maps(\/|\?|$)/i.test(u);

async function resolve(input, fetchFn, maxHops = 5) {
  let cur;
  try { cur = new URL(String(input || '').trim()); } catch (e) { return null; }
  if (cur.protocol !== 'https:' || !START(cur.hostname) || cur.username || cur.password || (cur.hostname === 'goo.gl' && !/^\/maps(\/|$)/.test(cur.pathname))) return null;
  for (let i = 0; i < maxHops; i++) {
    let r;
    try { r = await fetchFn(cur.toString(), { method: 'GET', redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (compatible; TopgFleet)', 'accept-language': 'en' }, signal: AbortSignal.timeout(6000) }); } catch (e) { return null; }
    const loc = r && r.headers && r.headers.get && r.headers.get('location');
    if (r && r.status >= 300 && r.status < 400 && loc) {
      let nx; try { nx = new URL(loc, cur); } catch (e) { return null; }
      if (nx.protocol !== 'https:' || !GOOGLE(nx.hostname)) return null;
      cur = nx;
      if (MAPS(cur.toString()) && /\/maps\/place\//.test(cur.pathname)) return cur.toString();   // the long address of a place: done
      continue;
    }
    return MAPS(cur.toString()) ? cur.toString() : null;
  }
  return null;
}
module.exports = { resolve, START, GOOGLE };
