// Pruebas v3.1: buscador universal, ruta /search del Worker y comité de estrategias.
// Ejecutar: node tests/v3.test.mjs
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const Y = await import('../js/symbols.js');
const { default: worker } = await import('../tools/cloudflare-worker.js');
const { computeSignals, simulate, makeParams } = await import('../js/engine.js');
const ST = await import('../js/strategies.js');
const { demoBase } = await import('./parity-lib.mjs');
const { runAnalysis } = await import('../js/analysis.js');
const { analyzeLight } = await import('../js/scanner.js');

let fails = 0, n = 0;
function ok(cond, msg) { n++; if (!cond) { fails++; console.log('✗ ' + msg); } else console.log('✓ ' + msg); }

// ══════════════════ 1 · Buscador: normalización y diccionario local ══════════════════
{
  const norm = (q) => { const r = Y.normalizeTicker(q); return r ? `${r.source}:${r.ticker}` : null; };
  ok(norm('BME:BBVA') === 'yahoo:BBVA.MC', 'TradingView BME:BBVA → BBVA.MC');
  ok(norm('NASDAQ:NVDA') === 'yahoo:NVDA', 'NASDAQ:NVDA → NVDA');
  ok(norm('NYSE:BRK.B') === 'yahoo:BRK-B', 'NYSE:BRK.B → BRK-B (notación de Yahoo)');
  ok(norm('BINANCE:BTCUSDT') === 'binance:BTCUSDT', 'BINANCE:BTCUSDT → Binance');
  ok(norm('FX:EURUSD') === 'yahoo:EURUSD=X', 'FX:EURUSD → EURUSD=X');
  ok(norm('OANDA:XAUUSD') === 'yahoo:GC=F', 'OANDA:XAUUSD → oro GC=F');
  ok(norm('XETR:SAP') === 'yahoo:SAP.DE', 'XETR:SAP → SAP.DE');
  ok(norm('EUR/USD') === 'yahoo:EURUSD=X', 'EUR/USD → EURUSD=X');
  ok(norm('usdjpy') === 'yahoo:JPY=X', 'USDJPY → JPY=X (símbolo de Yahoo)');
  ok(norm('BTC/USDT') === 'binance:BTCUSDT', 'BTC/USDT → Binance BTCUSDT');
  ok(norm('US500') === 'yahoo:^GSPC', 'US500 → ^GSPC');
  ok(norm('^IBEX') === 'yahoo:^IBEX', '^IBEX se respeta');
  ok(norm('BBVA') === null && norm('Nvidia') === null, 'nombres sin notación → búsqueda por nombre');

  const top = (q) => { const r = Y.searchLocal(q); return r.length ? r[0].symbol : null; };
  const cases = [['S&P 500', '^GSPC'], ['IBEX', '^IBEX'], ['BBVA', 'BBVA.MC'], ['Nvidia', 'NVDA'], ['Oro', 'GC=F'], ['EUR/USD', 'EURUSD=X'],
    ['santander', 'SAN.MC'], ['bitcoin', 'BTCUSDT'], ['btc', 'BTCUSDT'], ['petróleo', 'CL=F'], ['dax', '^GDAXI'], ['Inditex', 'ITX.MC'], ['euro dolar', 'EURUSD=X']];
  for (const [q, want] of cases) ok(top(q) === want, `«${q}» → ${want} (primer resultado: ${top(q)})`);
  const r = Y.searchLocal('BBVA')[0];
  ok(r.market === 'BME' && r.cls === 'stock', 'BBVA muestra mercado BME y clase acción');
  ok(Y.searchLocal('S&P 500')[0].market === 'INDEX', 'S&P 500 muestra mercado INDEX');
  ok(Y.searchLocal('bitcoin')[0].market.startsWith('CRYPTO'), 'bitcoin muestra mercado CRYPTO');
}

// ══════════════════ 2 · Buscador: Yahoo, Binance y conversión a activo ══════════════════
{
  const q = Y.fromYahooQuote({ symbol: 'BBVA.MC', shortname: 'BBVA', longname: 'Banco Bilbao Vizcaya Argentaria, S.A.', exchange: 'MCE', quoteType: 'EQUITY' });
  ok(q.market === 'BME' && q.cls === 'stock' && q.name.startsWith('Banco Bilbao'), 'Yahoo MCE → BME');
  ok(Y.fromYahooQuote({ symbol: 'NVDA', exchange: 'NMS', quoteType: 'EQUITY' }).market === 'NASDAQ', 'Yahoo NMS → NASDAQ');
  ok(Y.fromYahooQuote({ symbol: 'KO', exchange: 'NYQ', quoteType: 'EQUITY' }).market === 'NYSE', 'Yahoo NYQ → NYSE');
  ok(Y.fromYahooQuote({ symbol: '^GSPC', exchange: 'SNP', quoteType: 'INDEX' }).market === 'INDEX', 'índice → INDEX');
  ok(Y.fromYahooQuote({ symbol: 'EURUSD=X', exchange: 'CCY', quoteType: 'CURRENCY' }).market === 'FOREX', 'divisa → FOREX');
  ok(Y.fromYahooQuote({ symbol: 'BTC-USD', exchange: 'CCC', quoteType: 'CRYPTOCURRENCY' }).market === 'CRYPTO', 'cripto → CRYPTO');
  ok(Y.fromYahooQuote({ symbol: 'GC=F', exchange: 'CMX', quoteType: 'FUTURE' }).cls === 'commodity', 'futuro de oro → materia prima');
  const fund = Y.fromYahooQuote({ symbol: '0P0000XYZ.F', exchange: 'FRA', quoteType: 'MUTUALFUND' });
  ok(fund.tfs.length === 1 && fund.tfs[0] === '1D', 'un fondo solo admite 1D');
  ok(/solo tiene datos en 1D/.test(Y.tfHelp(Y.resultToAsset(fund), '1H')), 'mensaje claro en español si pides 1H de un fondo');
  ok(Y.fromYahooQuote({ symbol: 'X', quoteType: 'OPTION' }) === null, 'opciones descartadas');

  const a = Y.resultToAsset({ symbol: 'BBVA.MC', name: 'BBVA', market: 'BME', cls: 'stock', source: 'yahoo' });
  ok(a.key === 'CUSTOM' && a.symbol === 'BBVA.MC' && a.source === 'yahoo' && a.ticker === 'BBVA.MC', 'resultado Yahoo → activo personalizado');
  const b = Y.resultToAsset({ symbol: 'SOLUSDT', name: 'SOL/USDT', source: 'binance', cls: 'crypto', yahoo: 'SOL-USD' });
  ok(b.key === 'SOLUSDT', 'SOLUSDT del catálogo se reutiliza');
  const c = Y.resultToAsset({ symbol: 'PEPEUSDT', name: 'PEPE/USDT', source: 'binance', cls: 'crypto', yahoo: 'PEPE-USD' });
  ok(c.source === 'binance' && c.ticker === 'binance:PEPEUSDT' && c.yahoo === 'PEPE-USD', 'par de Binance fuera de catálogo con respaldo en Yahoo');
  ok(Y.resultToAsset({ symbol: '^GSPC', name: 'S&P 500', source: 'yahoo', cls: 'index' }).key === 'SPX', '^GSPC → activo del catálogo SPX');

  const list = ['BTCUSDT', 'BTCUSDC', 'BTCEUR', 'ETHBTC', 'ETHUSDT', 'SOLUSDT', 'PEPEUSDT'];
  const r = Y.searchBinanceList(list, 'btc');
  ok(r[0].symbol === 'BTCUSDT' && r.some((x) => x.symbol === 'BTCEUR'), 'Binance «btc» → BTCUSDT primero, también BTCEUR');
  ok(Y.searchBinanceList(list, 'ethereum')[0].symbol === 'ETHUSDT', 'Binance «ethereum» → ETHUSDT');

  // Yahoo search: Worker /search primero, luego ?url= por proxies
  const calls = [];
  const fakeOk = async (url) => { calls.push(url); return new Response(JSON.stringify({ quotes: [{ symbol: 'NVDA', shortname: 'NVIDIA', exchange: 'NMS', quoteType: 'EQUITY' }] }), { status: 200 }); };
  let res = await Y.searchYahoo('nvidia', { proxyUrl: 'https://mi.workers.dev', proxies: [{ name: 'pp', tpl: 'https://p/?u={url}' }], fetchFn: fakeOk });
  ok(calls[0] === 'https://mi.workers.dev/search?q=nvidia' && res.via === 'Worker /search' && res.results[0].market === 'NASDAQ', 'búsqueda vía Worker /search');
  calls.length = 0;
  const fakeOld = async (url) => { if (url.includes('/search?q=')) { calls.push(url); return new Response('Falta ?url=', { status: 400 }); } return fakeOk(url); };
  res = await Y.searchYahoo('nvidia', { proxyUrl: 'https://mi.workers.dev/?url={url}', proxies: [{ name: 'proxy personal', tpl: 'https://mi.workers.dev/?url={url}' }], fetchFn: fakeOld });
  ok(calls.length === 2 && calls[1].startsWith('https://mi.workers.dev/?url=https%3A%2F%2Fquery1.finance.yahoo.com%2Fv1%2Ffinance%2Fsearch') && res.results.length === 1,
    'Worker antiguo (sin /search): se usa su ruta ?url= como respaldo');
  res = await Y.searchYahoo('nvidia', { proxies: [], fetchFn: async () => { throw new Error('red'); } });
  ok(res.results.length === 0 && res.via === null, 'sin red: lista vacía (quedan los resultados locales)');
}

// ══════════════════ 3 · Worker: ruta /search ══════════════════
{
  const calls = [];
  globalThis.caches = { default: { match: async () => null, put: async () => {} } };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ quotes: [
      { symbol: 'BBVA.MC', shortname: 'BBVA', longname: 'Banco Bilbao', exchange: 'MCE', quoteType: 'EQUITY', typeDisp: 'Equity', extra: 'x' },
      { symbol: 'BBVA', exchange: 'NYQ', quoteType: 'EQUITY' },
      { symbol: 'BBVA250117C', quoteType: 'OPTION' },
    ], news: [{ title: 'x' }] }), { status: 200 });
  };
  const ORIGIN = 'https://yo.github.io';
  const req = (path, origin = ORIGIN) => new Request('https://w.example' + path, { headers: { Origin: origin } });
  const env = { ALLOWED_ORIGINS: ORIGIN };
  let r = await worker.fetch(req('/search?q=bbva'), env);
  const js = await r.json();
  ok(r.status === 200 && js.quotes.length === 2, '/search devuelve 200 con 2 resultados (descarta opciones)');
  ok(calls[0].startsWith('https://query1.finance.yahoo.com/v1/finance/search?q=bbva'), '/search consulta Yahoo Finance Search');
  ok(!('extra' in js.quotes[0]) && !('news' in js), 'respuesta reducida (sin campos ni noticias sobrantes)');
  ok(r.headers.get('Access-Control-Allow-Origin') === ORIGIN, '/search con CORS para tu origen');
  r = await worker.fetch(req('/search?q=' + 'x'.repeat(65)), env);
  ok(r.status === 400, '/search rechaza q > 64 caracteres');
  r = await worker.fetch(req('/search?q='), env);
  ok(r.status === 400, '/search rechaza q vacío');
  r = await worker.fetch(req('/search?q=bbva', 'https://otro.io'), env);
  ok(r.status === 403, '/search rechaza orígenes no permitidos');
  r = await worker.fetch(new Request('https://w.example/search?q=a', { method: 'POST', headers: { Origin: ORIGIN } }), env);
  ok(r.status === 405, '/search solo admite GET');
}

// ══════════════════ 4 · Comité: invariantes ══════════════════
{
  const data = demoBase();
  const p = makeParams({});
  const S = computeSignals(data, p, '4H');
  const E = ST.computeEnsemble(data, S, p, ST.makeEnsParams({}));
  const n = data.c.length;
  let badReg = 0, badVotes = 0, badOpp = 0, badFresh = 0, nSig = 0;
  for (let i = 0; i < n; i++) {
    for (const d of [1, -1]) {
      const sig = d === 1 ? E.long_sig[i] : E.short_sig[i];
      if (!sig) continue;
      nSig++;
      if (S.regime[i] === 2 || S.regime[i] === 3) badReg++;
      const sup = ST.STRATS.filter((x) => E.strat[x.k].vote[i] === d).length;
      if (sup < 2) badVotes++;
      if (ST.STRATS.some((x) => E.strat[x.k].vote[i] === -d && E.strat[x.k].vconf[i] >= 60)) badOpp++;
      if (!ST.STRATS.some((x) => E.strat[x.k].trig[i] === d)) badFresh++;
    }
  }
  ok(nSig > 20, `el comité genera señales en la demo (${nSig})`);
  ok(badReg === 0, 'nunca entra en TRANSICIÓN ni VOLATILIDAD EXTREMA');
  ok(badVotes === 0, 'toda señal tiene ≥ 2 estrategias a favor');
  ok(badOpp === 0, 'ninguna señal con un voto contrario fuerte (≥ 60 %)');
  ok(badFresh === 0, 'toda señal nace de un gatillo en la vela actual (no de votos viejos)');
  let confOk = true;
  for (const x of ST.STRATS) for (let i = 0; i < n; i++) { const c = E.strat[x.k].conf[i]; if (E.strat[x.k].trig[i] && !(c >= 0 && c <= 100)) confOk = false; }
  ok(confOk, 'confianzas de las 4 estrategias entre 0 y 100 %');

  // Solo CAE = motor original exacto
  const Ec = ST.computeEnsemble(data, S, p, ST.makeEnsParams({ decision: 'Solo CAE' }));
  const a = simulate(data, ST.decisionSignals(S, Ec), p, 0.05, 0.02), b = simulate(data, S, p, 0.05, 0.02);
  ok(JSON.stringify(a.trades) === JSON.stringify(b.trades), 'modo «Solo CAE» = backtest original idéntico');

  // Invest: ninguna estrategia ni el comité vende en corto
  const pi = makeParams({ account_mode: 'Invest (solo largos, sin apalancamiento)' });
  const Si = computeSignals(data, pi, '4H');
  const Ei = ST.computeEnsemble(data, Si, pi, ST.makeEnsParams({}));
  ok(!Ei.short_sig.some((x) => x) && ST.STRATS.every((x) => !Ei.strat[x.k].trig.some((t) => t === -1)), 'Invest: ni el comité ni las estrategias generan cortos');
  const si = simulate(data, ST.decisionSignals(Si, Ei), pi, 0, 0.02);
  ok(si.trades.every((t) => t.dir === 1), 'Invest: todas las operaciones del comité son largas');

  // Consenso más exigente → menos o igual señales
  const E3 = ST.computeEnsemble(data, S, p, ST.makeEnsParams({ ens_min_votes: 3, ens_min_weight: 2.0 }));
  const cnt = (e) => e.long_sig.reduce((s, x) => s + x, 0) + e.short_sig.reduce((s, x) => s + x, 0);
  ok(cnt(E3) <= cnt(E), `exigir 3 votos reduce las señales (${cnt(E)} → ${cnt(E3)})`);

  // Pesos según régimen
  ok(ST.weightsFor(1).trend > ST.weightsFor(1).mr && ST.weightsFor(0).mr > ST.weightsFor(0).trend && ST.weightsFor(2) === null && ST.weightsFor(3) === null,
    'pesos: tendencia pesa más en TENDENCIA, reversión en RANGO; 2 y 3 bloquean');

  // Análisis completo: tabla comparativa y etiquetas
  const js = runAnalysis(data, { key: 'DEMO', name: 'Demo', cls: 'crypto' }, { tf: '1H', params: {}, mcSims: 100, skipExtras: true });
  ok(js.committee && js.committee.table.length === 5 && js.committee.table[0].name === 'COMITÉ', 'el análisis incluye la tabla Comité + 4 estrategias');
  ok(js.committee.table.every((r) => r.curve.length === js.committee.curve_t.length), 'curvas de capital de las 5 alineadas en el tiempo');
  ok(js.trades.every((t) => /^Comité \d\/4$/.test(t.setup)), 'en modo comité las operaciones se etiquetan «Comité k/4»');
  ok(js.committee.snapshot.rows.length === 4, 'instantánea de votos de la última vela');
  const jsC = runAnalysis(data, { key: 'DEMO', name: 'Demo', cls: 'crypto' }, { tf: '1H', params: { decision: 'Solo CAE' }, mcSims: 100, skipExtras: true });
  ok(jsC.trades.every((t) => t.setup === 'Tendencia' || t.setup === 'Reversión'), 'en modo «Solo CAE» las operaciones conservan sus setups');
  const light = analyzeLight(data, { key: 'DEMO', name: 'Demo', cls: 'crypto' }, '1H', {});
  ok(light.row.committee && light.row.committee.votes.length === 4, 'el escáner muestra los votos del comité');
}

console.log(`\n${fails ? '✗' : '✓'} ${n - fails}/${n} pruebas v3.1 correctas`);
process.exit(fails ? 1 : 0);
