/**
 * Free report of an essay analysis (since 2026-12-07): the first quarter.
 *
 * The essay is graded in full, but a free account sees only the first
 * quarter of the feedback. The rest, and the grade itself, open with the
 * 7-day free trial. A free account gets:
 *
 *   - every comment that starts in the first 25% of the essay (the cut is
 *     carried to the end of that sentence), each with its comment and its
 *     suggested fix, in its own green, amber or red
 *   - after the cut: only how many comments of each kind there are
 *     (`preview.hidden`), never where they are or what they say
 *   - the score and feedback of the strongest rubric section, and the
 *     score of the weakest; the other sections show nothing
 *
 * and does not get: the grade, the /100 score, the clarity rating, the
 * other section scores, any other rubric feedback, the top suggestions,
 * the written report, one-click rewrites, the rubric check or export.
 *
 * All of it is cut here, on the server, so the hidden part never reaches
 * the browser. Keys stay present so the web app and the iOS decoders read
 * the same shape as a paid result. The saved row is never changed, so
 * starting the trial shows the full analysis straight away.
 */

const LOCKED_FEATURES = ['apply_revisions', 'specific_rewrites', 'rubric_alignment', 'export', 'grade'];

/** Share of the essay a free grade marks up in full. */
const PREVIEW_SHARE = 0.25;

const TYPES = ['strong', 'improve', 'concern'];

function countOf(list) {
  return Array.isArray(list) ? list.length : 0;
}

function isNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Where the open part of the essay ends: 25% in, carried to the end of that sentence. */
function previewCutoffIndex(content, annotations) {
  let length = typeof content === 'string' ? content.length : 0;
  if (!length) {
    // No text to measure (old rows): fall back to how far the highlights reach.
    length = (annotations || []).reduce((m, a) => (a && isNum(a.endIndex) ? Math.max(m, a.endIndex) : m), 0);
  }
  if (!length) return 0;
  const target = Math.floor(length * PREVIEW_SHARE);
  if (typeof content === 'string' && content.length) {
    const rest = content.slice(target);
    const m = rest.match(/[.!?]["”’')\]]*(\s|$)/);
    if (m && typeof m.index === 'number') return Math.min(content.length, target + m.index + m[0].trimEnd().length);
  }
  return target;
}

/**
 * Split the comments at the cut. A comment that starts before the cut is
 * kept whole (comment and suggested fix), and the cut moves to its end so
 * it is never sliced. Everything after it is only counted.
 */
function splitAnnotations(annotations, cutoff) {
  const open = [];
  const hidden = { total: 0, strong: 0, improve: 0, concern: 0 };
  let end = cutoff;
  for (const a of Array.isArray(annotations) ? annotations : []) {
    if (!a || typeof a !== 'object') continue;
    if (isNum(a.startIndex) && a.startIndex < cutoff) {
      const { revised, rewrite, ...keep } = a;
      open.push({ ...keep, rewriteLocked: true });
      if (isNum(a.endIndex)) end = Math.max(end, a.endIndex);
    } else {
      hidden.total += 1;
      if (TYPES.includes(a.type)) hidden[a.type] += 1;
    }
  }
  return { open, hidden, end };
}

function maxScoreOf(entry) {
  if (isNum(entry.max_score) && entry.max_score > 0) return entry.max_score;
  if (isNum(entry.maxScore) && entry.maxScore > 0) return entry.maxScore;
  return 100;
}

/**
 * Keep the score of the strongest and the weakest section, and the written
 * feedback on the strongest. Every other score and all other feedback go.
 */
function lockRubric(rubric) {
  if (!rubric || typeof rubric !== 'object' || Array.isArray(rubric)) {
    return { rubric, scoresLocked: 0, feedbackLocked: 0 };
  }
  const keys = Object.keys(rubric);
  const scored = keys
    .filter((k) => rubric[k] && typeof rubric[k] === 'object' && isNum(rubric[k].score))
    .map((k) => ({ key: k, ratio: rubric[k].score / maxScoreOf(rubric[k]) }));
  let strongest = null;
  let weakest = null;
  if (scored.length >= 2) {
    strongest = scored.reduce((best, s) => (s.ratio > best.ratio ? s : best)).key;
    weakest = scored.filter((s) => s.key !== strongest).reduce((worst, s) => (s.ratio <= worst.ratio ? s : worst)).key;
  }
  let scoresLocked = 0;
  let feedbackLocked = 0;
  const out = {};
  for (const key of keys) {
    const entry = rubric[key];
    if (!entry || typeof entry !== 'object') {
      out[key] = entry;
      continue;
    }
    if (key === strongest) {
      out[key] = { ...entry, previewRole: 'strongest' };
      continue;
    }
    feedbackLocked += 1;
    if (key === weakest) {
      out[key] = { ...entry, feedback: '', feedbackLocked: true, previewRole: 'weakest' };
      continue;
    }
    scoresLocked += 1;
    out[key] = { ...entry, score: null, feedback: '', feedbackLocked: true, scoreLocked: true };
  }
  return { rubric: out, scoresLocked, feedbackLocked };
}

function listFrom(annotations, type) {
  return annotations
    .filter((a) => a && a.type === type)
    .map((a) => ({ text: a.text, explanation: a.comment }));
}

/**
 * Was set on the saved analysis_results of a free account's first ever
 * essay grade between 2026-11-18 and 2026-12-05, when that one report was
 * given whole. Nothing sets it any more and it is ignored: a marked report
 * is cut like any other free report.
 */
const FREE_FULL_FLAG = 'ws_free_full';

/**
 * Redact one analysis payload. Handles both the live response
 * (camelCase extras, `rubricAlignment`) and a saved analysis_results blob
 * (`rubric_alignment`, `original_content`, strong_points etc).
 * `opts.content` is the essay text when the payload does not carry it.
 */
function redactAnalysisPayload(payload, opts = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  const annotations = Array.isArray(payload.annotations) ? payload.annotations : [];
  const content = typeof opts.content === 'string' ? opts.content : payload.original_content;

  const cutoff = previewCutoffIndex(content, annotations);
  const { open, hidden, end } = splitAnnotations(annotations, cutoff);
  const { rubric, scoresLocked, feedbackLocked } = lockRubric(payload.grade_rubric);
  const topSuggestions = Array.isArray(payload.top_suggestions) ? payload.top_suggestions : null;

  const lockedCounts = {
    comments: annotations.length,
    rewrites: countOf(payload.specific_rewrites)
      + annotations.filter((a) => a && typeof a === 'object' && (a.suggestion || a.revised || a.rewrite)).length,
    topSuggestions: countOf(topSuggestions),
    rubricCategories: payload.grade_rubric && typeof payload.grade_rubric === 'object' ? Object.keys(payload.grade_rubric).length : 0,
  };

  const out = {
    ...payload,
    overall_score: null,
    grade_estimate: null,
    clarity_rating: null,
    annotations: open,
    grade_rubric: rubric ?? payload.grade_rubric ?? null,
    top_suggestions: topSuggestions ? [] : payload.top_suggestions ?? null,
    result: '',
    specific_rewrites: null,
    lockedFeatures: LOCKED_FEATURES,
    lockedCounts,
    preview: {
      model: 'quarter',
      share: PREVIEW_SHARE,
      cutoffIndex: end,
      open: open.length,
      total: open.length + hidden.total,
      hidden,
      gradeLocked: true,
      // Kept empty: comments after the cut are counted, never placed.
      lockedMarks: [],
      rubricScoresLocked: scoresLocked,
      rubricFeedbackLocked: feedbackLocked,
      topSuggestionsLocked: countOf(topSuggestions),
    },
    isPreview: true,
  };
  delete out[FREE_FULL_FLAG];
  if ('comprehensive_analysis' in payload) out.comprehensive_analysis = '';
  if ('strong_points' in payload) out.strong_points = listFrom(open, 'strong');
  if ('areas_to_improve' in payload) out.areas_to_improve = listFrom(open, 'improve');
  if ('serious_concerns' in payload) out.serious_concerns = listFrom(open, 'concern');
  if ('rubric_alignment' in payload) out.rubric_alignment = null;
  if ('rubricAlignment' in payload) out.rubricAlignment = null;
  if ('ws_revision_cache' in payload) out.ws_revision_cache = {};
  return out;
}

/** Only the essay grade is a preview; citation reviews come back whole. */
function isGradedFeedback(analysisType) {
  return analysisType !== 'citation_review' && analysisType !== 'citation';
}

/** Redact a document_analyses row (its analysis_results blob). */
function redactAnalysisRow(row) {
  if (!row || typeof row !== 'object' || !isGradedFeedback(row.analysis_type)) return row;
  const out = { ...row };
  if (out.analysis_results && typeof out.analysis_results === 'object') {
    out.analysis_results = redactAnalysisPayload(out.analysis_results);
  }
  // Some rows carry the grade in their own columns too.
  for (const key of ['overall_score', 'grade_estimate', 'score', 'grade']) {
    if (key in out) out[key] = null;
  }
  return out;
}

module.exports = {
  FREE_FULL_FLAG,
  LOCKED_FEATURES,
  PREVIEW_SHARE,
  isGradedFeedback,
  previewCutoffIndex,
  redactAnalysisPayload,
  redactAnalysisRow,
};
