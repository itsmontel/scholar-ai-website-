/**
 * Free study pack (since 2026-12-07): the first quarter.
 *
 * The whole pack is generated and saved, but a free account sees only the
 * start of it. The rest opens with the 7-day free trial, like the essay
 * report (analysisRedaction.js). A free account gets:
 *
 *   - the original notes, whole (in notes mode they are the student's own)
 *   - the first quarter of the lesson slides, the flashcards and the quiz
 *     questions (at least a few of each, never all of them)
 *   - how many of each are locked, and how big the crossword and the three
 *     games are
 *
 * and does not get: the rest of those, the crossword, Crater Blast, Word
 * Tower or Word Blitz. Locked parts are cut here, on the server, so they
 * never reach the browser. The saved row is never changed, so starting the
 * trial shows the whole pack straight away.
 */

const PACK_PREVIEW_SHARE = 0.25;

/** Fewest items to show of each part, so the preview is worth trying. */
const MIN_OPEN = { lesson: 2, flashcards: 3, quiz: 3 };

/** Parts locked whole on the free plan. */
const LOCKED_PARTS = ['crossword', 'craterBlast', 'wordTower', 'wordBlitz'];

/** The list inside a game part: `questions` is an array, or `{ questions: [] }` on older packs. */
function gameQuestions(part) {
  if (!part || typeof part !== 'object') return [];
  if (Array.isArray(part.questions)) return part.questions;
  if (part.questions && Array.isArray(part.questions.questions)) return part.questions.questions;
  return [];
}

/** How many of `total` items a free pack opens: a quarter, at least `min`, never all of them. */
function openCount(total, min) {
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (total === 1) return 1;
  return Math.min(total - 1, Math.max(min, Math.ceil(total * PACK_PREVIEW_SHARE)));
}

function cutList(part, key, min) {
  if (!part || typeof part !== 'object') return { part, counts: null };
  const list = Array.isArray(part[key]) ? part[key] : null;
  if (!list) return { part, counts: null };
  const open = openCount(list.length, min);
  return { part: { ...part, [key]: list.slice(0, open) }, counts: { open, total: list.length } };
}

/**
 * Cut one study pack for a free account. Takes the pack object (the live
 * response, or the `questions` blob of a saved quizzes row) and returns a
 * copy with `preview` describing what was held back.
 */
function redactPack(pack) {
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return pack;
  if (pack.preview && pack.preview.model === 'quarter') return pack;

  const out = { ...pack };
  const preview = { model: 'quarter', share: PACK_PREVIEW_SHARE, locked: [] };

  const lesson = cutList(pack.lesson, 'slides', MIN_OPEN.lesson);
  out.lesson = lesson.part;
  if (lesson.counts) preview.lesson = lesson.counts;

  const cards = cutList(pack.flashcards, 'cards', MIN_OPEN.flashcards);
  out.flashcards = cards.part;
  if (cards.counts) preview.flashcards = cards.counts;

  const quiz = cutList(pack.quiz, 'questions', MIN_OPEN.quiz);
  out.quiz = quiz.part;
  if (quiz.counts) preview.quiz = quiz.counts;

  if (pack.crossword && typeof pack.crossword === 'object') {
    const words = Array.isArray(pack.crossword.placedWords) ? pack.crossword.placedWords.length
      : Array.isArray(pack.crossword.words) ? pack.crossword.words.length : 0;
    out.crossword = { locked: true, title: pack.crossword.title || null, wordCount: words };
    preview.crossword = { total: words };
    preview.locked.push('crossword');
  }
  for (const key of ['craterBlast', 'wordTower', 'wordBlitz']) {
    if (!pack[key] || typeof pack[key] !== 'object') continue;
    const total = gameQuestions(pack[key]).length;
    out[key] = { locked: true, questionCount: total };
    preview[key] = { total };
    preview.locked.push(key);
  }

  out.preview = preview;
  return out;
}

/** Redact a saved quizzes row when it is a study pack. Other study tools come back whole. */
function redactPackRow(row) {
  if (!row || typeof row !== 'object' || row.quiz_type !== 'study_pack') return row;
  if (!row.questions || typeof row.questions !== 'object' || Array.isArray(row.questions)) return row;
  return { ...row, questions: redactPack(row.questions) };
}

module.exports = {
  LOCKED_PARTS,
  PACK_PREVIEW_SHARE,
  openCount,
  redactPack,
  redactPackRow,
};
