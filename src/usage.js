// Anonymous usage counts: a visit (once a day per browser), a game opened, a review finished.
// The server only ever hears the event's name. What makes a visit "returning", or a game already
// counted, is worked out from notes kept in this browser.
const KEEP = 300; // games remembered as already counted

export function initUsage({ store, send, today }) {
  // Anyone with a saved game was here before counting began, so they are returning, not new.
  const beenBefore = store.get('cl:last') !== null;
  const waiting = [];
  let person = false, visitDay = null;

  const muted = () => store.get('cl:nocount') === true; // the owner's own browsers, set on the stats page
  function count(event) {
    if (muted()) return;
    if (person) send(event); else waiting.push(event);
  }
  function once(kind, key, quiet) {
    const all = store.get('cl:counted') || {}, list = all[kind] || [];
    if (list.includes(key)) return;
    store.set('cl:counted', { ...all, [kind]: [...list, key].slice(-KEEP) });
    if (!quiet) count(kind);
  }
  return {
    // Call on every real tap, key or scroll. Bots that only load the page never get here.
    active() {
      if (!person) { person = true; if (!muted()) waiting.splice(0).forEach(send); }
      const day = today();
      if (visitDay === day) return;
      visitDay = day;
      const last = store.get('cl:visit');
      if (last === day) return;
      store.set('cl:visit', day);
      count(last || beenBefore ? 'visit_back' : 'visit_new');
    },
    // "quiet" remembers a game without counting it: one reopened from an earlier visit isn't new use.
    game: (key, quiet = false) => once('game', key, quiet),
    review: (key, quiet = false) => once('review', key, quiet),
  };
}
