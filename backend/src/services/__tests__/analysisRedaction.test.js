/**
 * Free report: the grade and the score stay, with a few comments in full
 * and the score of the strongest and weakest rubric section. Every other
 * comment, score, piece of feedback, top suggestion and rewrite does not
 * reach the browser; only where the locked comments sit and how many.
 */
const { redactAnalysisPayload, redactAnalysisRow, openCommentCount, LOCKED_FEATURES, FREE_FULL_FLAG } = require('../analysisRedaction');

// 8 sentences of exactly 40 characters = 320 characters.
const sentences = Array.from({ length: 8 }, (_, i) => `S${i + 1} `.padEnd(38, 'w') + '. ');
const essay = sentences.join('');
const at = (i) => i * 40;

const ann = (id, type, sentence, extra = {}) => ({
  id, type, text: `s${sentence}`, startIndex: at(sentence - 1), endIndex: at(sentence - 1) + 30,
  comment: `comment ${id}`, suggestion: `rewrite ${id}`, ...extra,
});

const writtenAnalysis = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} of the written analysis about the whole essay.`).join('\n');

const full = {
  result: writtenAnalysis,
  overall_score: 84,
  grade_estimate: 'B',
  clarity_rating: 'Good',
  top_suggestions: ['Add a counterargument', 'Cite page numbers', 'Tighten the conclusion'],
  grade_rubric: {
    thesis_and_argument: { score: 17, max_score: 20, feedback: 'Clear claim.' },
    response_to_question: { score: 16, max_score: 20, feedback: 'On topic.' },
    use_of_evidence_and_textual_support: { score: 12, max_score: 15, feedback: 'Needs quotes.' },
    analysis_and_critical_thinking: { score: 15, max_score: 20, feedback: 'Goes deeper later.' },
    organization_and_structure: { score: 13, max_score: 15, feedback: 'Transitions.' },
    writing_quality_and_clarity: { score: 9, max_score: 10, feedback: 'Clean prose.' },
  },
  specific_rewrites: [{ original: 'a', rewritten: 'b', reason: 'c' }],
  annotations: [
    ann('1', 'strong', 1),
    ann('2', 'concern', 2, { revised: 'Historians agree' }),
    ann('3', 'improve', 4),
    ann('4', 'concern', 6),
    ann('5', 'concern', 7),
    ann('6', 'strong', 8),
  ],
  strong_points: [{ text: 's1', explanation: 'comment 1' }, { text: 's8', explanation: 'comment 6' }],
  areas_to_improve: [{ text: 's4', explanation: 'comment 3' }],
  serious_concerns: [{ text: 's2', explanation: 'comment 2' }, { text: 's6', explanation: 'comment 4' }],
  rubric_alignment: { met: [] },
  ws_revision_cache: { '2': 'Historians agree' },
  original_content: essay,
};

test('opens at most 3 comments and never more than a third of them', () => {
  expect([0, 1, 2, 3, 5, 6, 8, 9, 12, 30].map(openCommentCount)).toEqual([0, 1, 1, 1, 1, 2, 2, 3, 3, 3]);
});

test('keeps the grade and the score', () => {
  const r = redactAnalysisPayload(full);
  expect(r.overall_score).toBe(84);
  expect(r.grade_estimate).toBe('B');
  expect(r.clarity_rating).toBe('Good');
  expect(r.original_content).toBe(essay);
  expect(r.isPreview).toBe(true);
  expect(r.lockedFeatures).toEqual(LOCKED_FEATURES);
});

test('opens a needs-work comment and a strong point, and keeps serious concerns locked', () => {
  const r = redactAnalysisPayload(full);
  // 6 comments: 2 open. The first "improve" and the first "strong".
  expect(r.annotations.map((a) => [a.id, a.type, a.comment, a.rewriteLocked])).toEqual([
    ['1', 'strong', 'comment 1', true],
    ['3', 'improve', 'comment 3', true],
  ]);
  expect(r.preview.model).toBe('teaser');
  expect(r.preview.open).toBe(2);
  expect(r.preview.total).toBe(6);
  expect(r.preview.hidden).toEqual({ total: 4, strong: 1, improve: 0, concern: 3 });
  expect(r.preview.cutoffIndex).toBe(at(3) + 30);
  expect(r.strong_points).toEqual([{ text: 's1', explanation: 'comment 1' }]);
  expect(r.areas_to_improve).toEqual([{ text: 's4', explanation: 'comment 3' }]);
  expect(r.serious_concerns).toEqual([]);
});

test('a locked comment is sent as a place in the essay: no kind, no wording', () => {
  const r = redactAnalysisPayload(full);
  expect(r.preview.lockedMarks).toEqual([
    { id: 'locked-2', startIndex: at(1), endIndex: at(1) + 30, text: 's2' },
    { id: 'locked-4', startIndex: at(5), endIndex: at(5) + 30, text: 's6' },
    { id: 'locked-5', startIndex: at(6), endIndex: at(6) + 30, text: 's7' },
    { id: 'locked-6', startIndex: at(7), endIndex: at(7) + 30, text: 's8' },
  ]);
  const text = JSON.stringify(r);
  for (const hidden of ['comment 2', 'comment 4', 'comment 5', 'comment 6']) expect(text).not.toContain(hidden);
  expect(JSON.stringify(r.preview.lockedMarks)).not.toMatch(/strong|improve|concern/);
});

test('opens a serious concern only when there is nothing else to show', () => {
  const onlyConcerns = { ...full, annotations: [ann('1', 'concern', 1), ann('2', 'concern', 3), ann('3', 'concern', 5)] };
  const r = redactAnalysisPayload(onlyConcerns);
  expect(r.annotations.map((a) => a.id)).toEqual(['1']);
  expect(r.preview.hidden).toEqual({ total: 2, strong: 0, improve: 0, concern: 2 });
});

test('an essay with no comments has nothing open and nothing locked', () => {
  const r = redactAnalysisPayload({ ...full, annotations: [] });
  expect(r.annotations).toEqual([]);
  expect(r.preview.lockedMarks).toEqual([]);
  expect(r.preview.hidden.total).toBe(0);
});

test('keeps the strongest and weakest section score, and feedback on the strongest only', () => {
  const r = redactAnalysisPayload(full);
  // Ratios: .85 .80 .80 .75 .87 .90 -> strongest is writing quality, weakest is analysis.
  expect(Object.values(r.grade_rubric).map((e) => e.score)).toEqual([null, null, null, 15, null, 9]);
  expect(Object.values(r.grade_rubric).map((e) => e.feedback)).toEqual(['', '', '', '', '', 'Clean prose.']);
  expect(r.grade_rubric.writing_quality_and_clarity.previewRole).toBe('strongest');
  expect(r.grade_rubric.analysis_and_critical_thinking.previewRole).toBe('weakest');
  expect(r.grade_rubric.thesis_and_argument.scoreLocked).toBe(true);
  expect(r.grade_rubric.thesis_and_argument.max_score).toBe(20);
  expect(r.preview.rubricScoresLocked).toBe(4);
  expect(r.preview.rubricFeedbackLocked).toBe(5);
  const text = JSON.stringify(r);
  for (const hidden of ['Clear claim.', 'On topic.', 'Needs quotes.', 'Goes deeper later.', 'Transitions.']) expect(text).not.toContain(hidden);
});

test('holds back every top suggestion and says how many', () => {
  const r = redactAnalysisPayload(full);
  expect(r.top_suggestions).toEqual([]);
  expect(r.preview.topSuggestionsLocked).toBe(3);
  expect(JSON.stringify(r)).not.toContain('Add a counterargument');
});

test('cuts the written analysis to its opening sentences', () => {
  const r = redactAnalysisPayload(full);
  expect(r.result).toBe('Line 1 of the written analysis about the whole essay.');
  const long = `## Overall\n\n${'This sentence is exactly forty chars long. '.repeat(20).trim()}\n\nSecond paragraph.`;
  const cut = redactAnalysisPayload({ ...full, result: long }).result;
  expect(cut.startsWith('## Overall\n\nThis sentence')).toBe(true);
  expect(cut.length).toBeLessThanOrEqual('## Overall\n\n'.length + 320);
  expect(cut.endsWith('long.')).toBe(true);
  expect(cut).not.toContain('Second paragraph');
});

test('removes every rewrite and the rubric check', () => {
  const r = redactAnalysisPayload(full);
  const text = JSON.stringify(r);
  for (const secret of ['rewrite 1', 'rewrite 2', 'rewrite 3', 'Historians agree', 'rewritten']) expect(text).not.toContain(secret);
  expect(r.annotations.every((a) => a.suggestion === '' && !('revised' in a))).toBe(true);
  expect(r.specific_rewrites).toBeNull();
  expect(r.rubric_alignment).toBeNull();
  expect(r.ws_revision_cache).toEqual({});
  expect(r.lockedCounts).toEqual({ comments: 6, rewrites: 7, topSuggestions: 3, rubricCategories: 6 });
});

test('redacts saved rows but leaves citation reviews whole', () => {
  const row = { id: 'a', analysis_type: 'comprehensive', analysis_results: full };
  const out = redactAnalysisRow(row).analysis_results;
  expect(out.annotations).toHaveLength(2);
  expect(out.annotations[0].suggestion).toBe('');
  const citation = { id: 'b', analysis_type: 'citation_review', analysis_results: full };
  expect(redactAnalysisRow(citation)).toBe(citation);
});

test('comments saved without a position are still counted and locked', () => {
  const annotations = Array.from({ length: 12 }, (_, i) => ({ type: i % 2 ? 'improve' : 'strong', text: `quote ${i}`, comment: `note ${i}` }));
  const r = redactAnalysisPayload({ annotations, grade_rubric: null });
  expect(r.annotations).toHaveLength(3);
  expect(r.preview.lockedMarks).toHaveLength(9);
  expect(r.preview.lockedMarks[0]).toEqual({ id: 'locked-2', startIndex: null, endIndex: null, text: 'quote 2' });
});

test('a report already marked whole (first grades before 5 December 2026) is never cut', () => {
  const payload = { ...full, [FREE_FULL_FLAG]: true };
  expect(redactAnalysisPayload(payload)).toBe(payload);
  const row = { analysis_type: 'comprehensive', analysis_results: payload };
  expect(redactAnalysisRow(row).analysis_results).toBe(payload);
  // Without the mark the same report is a preview.
  const cut = redactAnalysisPayload({ ...payload, [FREE_FULL_FLAG]: undefined });
  expect(cut.isPreview).toBe(true);
  expect(cut.annotations.length).toBeLessThan(full.annotations.length);
});
