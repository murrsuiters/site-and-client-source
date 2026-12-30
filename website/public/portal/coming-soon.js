// The coming soon screen: a full-page cover with the logo,
// "Coming soon", a countdown when the admin set a date, what is coming, a
// Discord button, and at the bottom a small player that sings one random
// song from /coming-soon/songs/ and shows the word being sung.
//
//   const soon = createComingSoon(root, { onOpen, onSignIn, onLogout });
//   soon.show({ date, signedIn, name });  soon.hide();
//
// root = the #soon section (portal/index.html). The songs are listed in
// /coming-soon/songs.json: [{ id, title, artist, audio, words }], where
// `words` is a file of [{ w, s, e, l }] (the word, when it starts and ends in
// seconds, and its line number). The screen shows one line at a time, from
// when its first word starts. website/tools/lyrics/ makes those files from the audio.
const $ = (root, name) => root.querySelector(`[data-soon="${name}"]`);
const pad = (n) => String(n).padStart(2, "0");
const HOLD = 2.5; // a line stays up this long after its last word, if no line follows

/** Words -> lines [{ text, s, e }]. Without line numbers (words only heard): a new line after a pause or 8 words. */
function toLines(words) {
  const lines = [];
  let last = null, count = 0;
  for (const w of words) {
    const fresh = w.l !== undefined ? w.l !== last?.l : !last || w.s - last.e > 0.8 || count >= 8;
    if (fresh) { lines.push({ l: w.l, words: [], s: w.s, e: w.e }); count = 0; }
    const line = lines.at(-1);
    line.words.push(w.w); line.e = Math.max(line.e, w.e); count++; last = { l: w.l, e: w.e };
  }
  return lines.map((x) => ({ text: x.words.join(" "), s: x.s, e: x.e }));
}

export function createComingSoon(root, { onOpen = () => {}, onSignIn = () => {}, onLogout = () => {} } = {}) {
  let timer = 0, frame = 0, songs = null, current = null, wanted = false, opened = false;
  const audio = new Audio();
  audio.preload = "none";
  const word = $(root, "word"), title = $(root, "song"), play = $(root, "play");

  // ---- countdown -----------------------------------------------------------------
  function tick(date) {
    const left = date - Date.now();
    if (left <= 0) {
      $(root, "count").hidden = true;
      $(root, "live").hidden = false;
      if (!opened) { opened = true; setTimeout(onOpen, 1500); }
      return;
    }
    const s = Math.floor(left / 1000);
    const [d, h, m, sec] = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60];
    $(root, "d").textContent = String(d); $(root, "h").textContent = pad(h); $(root, "m").textContent = pad(m); $(root, "s").textContent = pad(sec);
  }

  // ---- the song ------------------------------------------------------------------
  async function pick() {
    songs ??= await fetch("/coming-soon/songs.json").then((r) => (r.ok ? r.json() : [])).catch(() => []);
    if (!songs.length) return null;
    const others = songs.filter((s) => s.id !== current?.song.id);
    const song = others[Math.floor(Math.random() * others.length)] ?? songs[0];
    const words = await fetch(song.words).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    return { song, lines: toLines(words) };
  }
  async function load() {
    current = await pick();
    if (!current) { root.querySelector(".soon-music").hidden = true; return false; }
    audio.src = current.song.audio;
    title.textContent = `${current.song.title}${current.song.artist ? ` · ${current.song.artist}` : ""}`;
    return true;
  }
  // The line being sung: the last one that has started, kept up until the next begins (or a pause after its end).
  function paint() {
    frame = requestAnimationFrame(paint);
    if (!current || audio.paused) return; // paused: the line stays as it is
    const t = audio.currentTime, lines = current.lines;
    let lo = 0, hi = lines.length - 1, at = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (lines[mid].s <= t) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    const line = at >= 0 && t <= lines[at].e + HOLD ? lines[at] : null;
    if (word.dataset.at !== String(line ? at : -1)) {
      word.dataset.at = String(line ? at : -1);
      word.textContent = line ? line.text : "";
      word.classList.remove("pop"); void word.offsetWidth; word.classList.add("pop");
    }
  }
  async function start() {
    wanted = true;
    if (!current && !(await load())) return;
    try { await audio.play(); } catch { setPlaying(false); return; }
    cancelAnimationFrame(frame); paint();
  }
  function stop() { wanted = false; audio.pause(); }
  function setPlaying(on) {
    play.textContent = on ? "❚❚" : "▶";
    play.setAttribute("aria-label", on ? "Pause the music" : "Play the music");
    root.classList.toggle("playing", on);
  }
  audio.addEventListener("playing", () => setPlaying(true));
  audio.addEventListener("pause", () => setPlaying(false));
  audio.addEventListener("ended", async () => { if (await load() && wanted) audio.play().catch(() => setPlaying(false)); });
  play.addEventListener("click", () => (audio.paused ? start() : stop()));

  $(root, "signin").addEventListener("click", () => onSignIn());
  $(root, "logout").addEventListener("click", () => onLogout());

  return {
    /** date: ms or null; signedIn: the account is signed in (without early access); name: its username. */
    show({ date = null, signedIn = false, name = "" } = {}) {
      root.hidden = false;
      document.body.classList.add("soon-open");
      clearInterval(timer);
      opened = false;
      $(root, "count").hidden = !date; $(root, "live").hidden = true;
      if (date) { tick(date); timer = setInterval(() => tick(date), 1000); }
      $(root, "signin").hidden = signedIn;
      $(root, "who").hidden = !signedIn;
      $(root, "who-name").textContent = name ? `@${name}` : "";
      // Browsers only start sound after a tap or click: try, and the button is there when that is refused.
      if (!current && !wanted) start().catch(() => {});
      else if (!frame) paint();
    },
    hide() {
      root.hidden = true;
      document.body.classList.remove("soon-open");
      clearInterval(timer);
      stop();
      cancelAnimationFrame(frame); frame = 0;
      word.textContent = ""; word.dataset.at = "-1";
    }
  };
}
