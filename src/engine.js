// Stockfish in a Web Worker, one search at a time.
export class Engine {
  constructor(onFail = () => {}) {
    this.onFail = onFail;
    this.failed = false;
    this.chain = Promise.resolve();
    this.cur = null;
    try {
      this.w = new Worker('stockfish.js');
    } catch (e) {
      this.fail(); return;
    }
    this.w.onerror = () => this.fail();
    this.w.onmessage = (e) => this.onLine(String(e.data));
    this.ready = new Promise((res) => { this.onReady = res; });
    this.w.postMessage('uci');
    this.w.postMessage('setoption name Hash value 32');
    this.w.postMessage('setoption name Contempt value 0');
    this.w.postMessage('setoption name UCI_AnalyseMode value true');
    this.w.postMessage('isready');
    this.timer = setTimeout(() => { if (!this.isReady) this.fail(); }, 20000);
  }
  fail() {
    this.failed = true;
    if (this.onReady) this.onReady(); // let queued searches come back empty instead of waiting forever
    if (this.cur) { this.cur.resolve(null); this.cur = null; }
    if (this.onReset) { this.onReset(); this.onReset = null; }
    this.onFail();
  }
  onLine(line) {
    if (line === 'readyok') {
      if (!this.isReady) { this.isReady = true; clearTimeout(this.timer); this.onReady(); }
      else if (this.onReset) { const done = this.onReset; this.onReset = null; done(); }
      return;
    }
    const c = this.cur;
    if (!c) return;
    if (line.startsWith('info') && line.includes(' pv ') && !line.includes('bound')) {
      const t = line.split(' ');
      const i = t.indexOf('score');
      if (i < 0) return;
      const info = { pv: t.slice(t.indexOf('pv') + 1).filter((u) => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u)) };
      if (t[i + 1] === 'cp') info.cp = +t[i + 2]; else info.mate = +t[i + 2];
      c.info = info;
    } else if (line.startsWith('bestmove')) {
      const best = line.split(' ')[1];
      const r = c.info || {};
      this.cur = null;
      c.resolve({ ...r, best: best && best !== '(none)' ? best : null });
    }
  }
  // Wipe the engine's memory (hash table and move-ordering history) so a game's grades never
  // depend on what was analysed before it (DEF-12). Queued like a search, so it never cuts one off.
  reset() {
    const job = () => new Promise((resolve) => {
      if (this.failed) return resolve();
      this.onReset = resolve;
      this.w.postMessage('ucinewgame');
      this.w.postMessage('setoption name Clear Hash');
      this.w.postMessage('isready');
    });
    this.chain = this.chain.then(() => this.ready).then(job);
    return this.chain;
  }
  analyse(fen, depth) {
    const job = () => new Promise((resolve) => {
      if (this.failed) return resolve(null);
      this.cur = { resolve, info: null };
      this.w.postMessage('position fen ' + fen);
      this.w.postMessage('go depth ' + depth);
    });
    this.chain = this.chain.then(() => this.ready).then(job);
    return this.chain;
  }
  stop() { if (this.cur && this.w) this.w.postMessage('stop'); }
}
