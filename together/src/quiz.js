// Moggtify Together – the song quiz.
//
// Everyone in the lobby hears the same seconds of a song and picks its title
// from four. The sooner, the more points. The server draws the songs and the
// wrong answers, so whoever starts a quiz can play along, and what listeners
// get while they're guessing doesn't say which answer is right.
//
// Every song goes through three phases: "ready" (everyone loads it, paused),
// "guess", and "reveal" (it goes on, now with its title and cover). After the
// last one the quiz is "done" and its result stays for a while. This file only
// makes the questions and counts; room.js plays the songs and moves it on.

export const QUIZ = {
  songs: 10,        // in one quiz, or as many as the list has
  least: 4,         // different songs a list needs: a question has four answers
  pool: 100,        // songs taken from one message
  readyMs: 4_000,
  guessMs: 20_000,
  revealMs: 7_000,
  resultMs: 120_000,
  spareMs: 8_000,   // what's left of a song after its reveal, at least
  best: 1000,       // points for the right answer right away …
  last: 500,        // … and in the last moment
};

function shuffled(list, random) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// "Song - Remastered 2011" and "Song (feat. X)" are the same answer.
const titleKey = (name) => {
  const s = name.toLowerCase();
  return s.replace(/\s+[-–—]\s.*$|\s*[([].*$/g, "").replace(/[^\p{L}\p{N}]+/gu, "") || s;
};

// Somewhere in the middle, with enough of the song left for the whole round.
function startOf(t, random) {
  if (!t.duration) return 30_000;
  const latest = t.duration - QUIZ.guessMs - QUIZ.revealMs - QUIZ.spareMs;
  return Math.max(0, Math.round(Math.min(t.duration * (0.2 + 0.25 * random()), latest)));
}

// The questions, from a list's songs (cleaned by the caller). None: the list
// doesn't have enough different ones.
export function makeRounds(tracks, random = Math.random) {
  const songs = new Map();
  for (const t of shuffled(tracks, random)) {
    if (t.duration && t.duration < QUIZ.guessMs + QUIZ.revealMs + QUIZ.spareMs) continue;
    const k = titleKey(t.name);
    if (!songs.has(k)) songs.set(k, t);
  }
  const all = [...songs.values()];
  if (all.length < QUIZ.least) return [];
  return all.slice(0, QUIZ.songs).map((t) => {
    const wrong = shuffled(all.filter((x) => x !== t), random).slice(0, 3);
    const answers = shuffled([t, ...wrong], random);
    return {
      track: t,
      start: startOf(t, random),
      right: answers.indexOf(t),
      answers: answers.map((x) => ({ name: x.name, artists: x.artists })),
    };
  });
}

// Points for the right answer after `ms`.
export function pointsFor(ms) {
  const late = Math.min(1, Math.max(0, ms / QUIZ.guessMs));
  return Math.round((QUIZ.best - (QUIZ.best - QUIZ.last) * late) / 10) * 10;
}

// What listeners get to know. `answered`: who has picked something already.
export function publicQuiz(q) {
  if (!q) return null;
  const r = q.rounds[q.at], open = q.phase === "reveal";
  return {
    id: q.id, by: q.by, name: q.name, phase: q.phase, round: q.at + 1, of: q.rounds.length || q.at + 1,
    began: q.began, until: q.until,
    answers: open || q.phase === "guess" ? r.answers : [],
    answered: Object.keys(q.picks),
    right: open ? r.right : -1,
    picks: open ? q.picks : {},
    scores: q.scores,
  };
}
