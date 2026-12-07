/**
 * Free report (since 2026-12-07): the first quarter of the essay marked in
 * full, every comment after it only counted, the grade and score locked,
 * and the strongest and weakest rubric section the only scores shown.
 */
const { redactAnalysisPayload, redactAnalysisRow, previewCutoffIndex, LOCKED_FEATURES, FREE_FULL_FLAG } = require('../analysisRedaction');

// 8 sentences of exactly 40 characters = 320 characters. 25% is index 80,
// the first letter of sentence 3, so the cut carries to the end of
// sentence 3 (index 119).
const sentences = Array.from({ length: 8 }, (_, i) => `S${i + 1} `.padEnd(38, 'w') + '. ');
const essay = sentences.join('');
const at = (i) => i * 40;

const ann = (id, type, sentence, extra = {}) => ({
  id, type, text: `s${sentence}`, startIndex: at(sentence - 1), endIndex: at(sentence - 1) + 30,
  comment: `comment ${id}`, suggestion: `fix ${id}`, ...extra,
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

test('the cut lands at the end of the sentence a quarter of the way in', () => {
  expect(essay.length).toBe(320);
  expect(previewCutoffIndex(essay, full.annotations)).toBe(at(3) - 1);
});

test('locks the grade, the score and the clarity rating', () => {
  const r = redactAnalysisPayload(full);
  expect(r.overall_score).toBeNull();
  expect(r.grade_estimate).toBeNull();
  expect(r.clarity_rating).toBeNull();
  expect(r.preview.gradeLocked).toBe(true);
  expect(r.lockedFeatures).toEqual(LOCKED_FEATURES);
  expect(r.isPreview).toBe(true);
  expect(r.original_content).toBe(essay);
});

test('marks the first quarter in full, with each comment and its fix', () => {
  const r = redactAnalysisPayload(full);
  expect(r.annotations.map((a) => [a.id, a.type, a.comment, a.suggestion])).toEqual([
    ['1', 'strong', 'comment 1', 'fix 1'],
    ['2', 'concern', 'comment 2', 'fix 2'],
  ]);
  expect(r.annotations.every((a) => a.rewriteLocked === true && !('revised' in a))).toBe(true);
  expect(r.preview.model).toBe('quarter');
  expect(r.preview.open).toBe(2);
  expect(r.preview.total).toBe(6);
  expect(r.preview.cutoffIndex).toBe(at(3) - 1);
  expect(r.strong_points).toEqual([{ text: 's1', explanation: 'comment 1' }]);
  expect(r.areas_to_improve).toEqual([]);
  expect(r.serious_concerns).toEqual([{ text: 's2', explanation: 'comment 2' }]);
});

test('after the cut only the counts are sent: no place, no wording', () => {
  const r = redactAnalysisPayload(full);
  expect(r.preview.hidden).toEqual({ total: 4, strong: 1, improve: 1, concern: 2 });
  expect(r.preview.lockedMarks).toEqual([]);
  const text = JSON.stringify(r);
  for (const hidden of ['comment 3', 'comment 4', 'comment 5', 'comment 6', 'fix 3', 'fix 6', '"s6"', '"s7"']) {
    expect(text).not.toContain(hidden);
  }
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

test('holds back the top suggestions and the written report', () => {
  const r = redactAnalysisPayload(full);
  expect(r.top_suggestions).toEqual([]);
  expect(r.preview.topSuggestionsLocked).toBe(3);
  expect(r.result).toBe('');
  const text = JSON.stringify(r);
  expect(text).not.toContain('Add a counterargument');
  expect(text).not.toContain('written analysis');
});

test('removes the rewrites and the rubric check', () => {
  const r = redactAnalysisPayload(full);
  const text = JSON.stringify(r);
  for (const secret of ['Historians agree', 'rewritten']) expect(text).not.toContain(secret);
  expect(r.specific_rewrites).toBeNull();
  expect(r.rubric_alignment).toBeNull();
  expect(r.ws_revision_cache).toEqual({});
  expect(r.lockedCounts).toEqual({ comments: 6, rewrites: 7, topSuggestions: 3, rubricCategories: 6 });
});

test('a live response uses the essay passed in when the payload has none', () => {
  const { original_content, ...live } = full;
  const r = redactAnalysisPayload(live, { content: essay });
  expect(r.annotations.map((a) => a.id)).toEqual(['1', '2']);
});

test('redacts saved rows, including grade columns on the row, but leaves citation reviews whole', () => {
  const row = { id: 'a', analysis_type: 'comprehensive', overall_score: 84, grade_estimate: 'B', analysis_results: full };
  const out = redactAnalysisRow(row);
  expect(out.overall_score).toBeNull();
  expect(out.grade_estimate).toBeNull();
  expect(out.analysis_results.annotations).toHaveLength(2);
  expect(out.analysis_results.grade_estimate).toBeNull();
  const citation = { id: 'b', analysis_type: 'citation_review', analysis_results: full };
  expect(redactAnalysisRow(citation)).toBe(citation);
});

test('a report marked whole before 5 December 2026 is cut like any other', () => {
  const payload = { ...full, [FREE_FULL_FLAG]: true };
  const cut = redactAnalysisPayload(payload);
  expect(cut.isPreview).toBe(true);
  expect(cut.grade_estimate).toBeNull();
  expect(cut.annotations).toHaveLength(2);
  expect(FREE_FULL_FLAG in cut).toBe(false);
});
