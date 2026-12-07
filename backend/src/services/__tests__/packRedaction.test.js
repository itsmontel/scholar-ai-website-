/**
 * Free study pack (since 2026-12-07): the first quarter of the lesson,
 * flashcards and quiz; the crossword and the games locked; counts only for
 * the rest.
 */
const { redactPack, redactPackRow, openCount } = require('../packRedaction');

const list = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1));

const pack = {
  originalNotes: 'My notes about the French Revolution.',
  inputType: 'notes',
  lesson: { title: 'The Revolution', slides: list(12, (i) => ({ title: `Slide ${i}`, body: `body ${i}` })) },
  flashcards: { title: 'Cards', cards: list(15, (i) => ({ front: `front ${i}`, back: `back ${i}` })) },
  quiz: { title: 'Quiz', questions: list(16, (i) => ({ question: `question ${i}`, answer: `answer ${i}` })) },
  crossword: { title: 'Terms', grid: [['A']], placedWords: list(8, (i) => ({ word: `WORD${i}`, clue: `clue ${i}` })) },
  craterBlast: { questions: list(20, (i) => ({ q: `blast ${i}` })) },
  wordTower: { questions: list(18, (i) => ({ q: `tower ${i}` })) },
  wordBlitz: { questions: { questions: list(30, (i) => ({ q: `blitz ${i}` })) } },
};

test('opens a quarter of each list, at least a few, never all of it', () => {
  expect([0, 1, 2, 3, 4, 8, 12, 15, 16, 25].map((n) => openCount(n, 3))).toEqual([0, 1, 1, 2, 3, 3, 3, 4, 4, 7]);
  expect([2, 8, 12].map((n) => openCount(n, 2))).toEqual([1, 2, 3]);
});

test('keeps the notes and the first quarter of the lesson, flashcards and quiz', () => {
  const r = redactPack(pack);
  expect(r.originalNotes).toBe(pack.originalNotes);
  expect(r.lesson.title).toBe('The Revolution');
  expect(r.lesson.slides.map((s) => s.title)).toEqual(['Slide 1', 'Slide 2', 'Slide 3']);
  expect(r.flashcards.cards.map((c) => c.front)).toEqual(['front 1', 'front 2', 'front 3', 'front 4']);
  expect(r.quiz.questions.map((q) => q.question)).toEqual(['question 1', 'question 2', 'question 3', 'question 4']);
  expect(r.preview).toMatchObject({
    model: 'quarter',
    lesson: { open: 3, total: 12 },
    flashcards: { open: 4, total: 15 },
    quiz: { open: 4, total: 16 },
  });
});

test('locks the crossword and the three games, keeping only their size', () => {
  const r = redactPack(pack);
  expect(r.crossword).toEqual({ locked: true, title: 'Terms', wordCount: 8 });
  expect(r.craterBlast).toEqual({ locked: true, questionCount: 20 });
  expect(r.wordTower).toEqual({ locked: true, questionCount: 18 });
  expect(r.wordBlitz).toEqual({ locked: true, questionCount: 30 });
  expect(r.preview.locked).toEqual(['crossword', 'craterBlast', 'wordTower', 'wordBlitz']);
});

test('nothing after the open quarter reaches the browser', () => {
  const text = JSON.stringify(redactPack(pack));
  for (const hidden of ['Slide 4', 'front 5', 'back 15', 'question 5', 'answer 16', 'WORD1', 'clue 3', 'blast 1', 'tower 2', 'blitz 9']) {
    expect(text).not.toContain(hidden);
  }
});

test('missing parts stay missing, and a pack already cut is left alone', () => {
  const small = { originalNotes: 'n', quiz: { questions: list(3, (i) => ({ question: `q${i}` })) }, crossword: null };
  const r = redactPack(small);
  expect(r.quiz.questions).toHaveLength(2);
  expect(r.crossword).toBeNull();
  expect(r.lesson).toBeUndefined();
  expect(r.preview.locked).toEqual([]);
  expect(redactPack(r)).toBe(r);
});

test('redacts saved study pack rows only', () => {
  const row = { id: 'a', quiz_type: 'study_pack', title: 'Pack', questions: pack };
  const out = redactPackRow(row);
  expect(out.questions.flashcards.cards).toHaveLength(4);
  expect(out.title).toBe('Pack');
  const quizRow = { id: 'b', quiz_type: 'multiple_choice', questions: [{ question: 'x' }] };
  expect(redactPackRow(quizRow)).toBe(quizRow);
});
