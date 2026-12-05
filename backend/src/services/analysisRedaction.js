/**
 * Free report of an essay analysis: a taste, not the report.
 *
 * A free grade has to prove the grader read this essay and leave the
 * student wanting the rest. So a free account gets:
 *
 *   - the grade and the /100 score, whole (the landing page promises them)
 *   - up to 3 comments in full, never more than a third of them, and no
 *     serious concern while anything else can be shown
 *   - where every other comment sits in the essay, with no colour and no
 *     wording (`preview.lockedMarks`), and how many of each kind there are
 *   - the score of the strongest and the weakest rubric section; written
 *     feedback on the strongest only
 *   - the opening sentences of the written analysis
 *
 * and does not get: the other comments, the other section scores, any
 * other rubric feedback, the top suggestions, rewrites, the rubric check
 * or export.
 *
 * All of it is cut here, on the server, so the hidden part never reaches
 * the browser. `annotations` keeps the paid shape and holds only the open
 * comments, so the web app and the iOS decoders read it unchanged. The
 * saved row is never changed, so upgrading shows the full analysis
 * straight away.
 */

const LOCKED_FEATURES = ['apply_revisions', 'specific_rewrites', 'rubric_alignment', 'export'];

/** Most comments a free grade shows in full. */
const OPEN_COMMENTS = 3;
/** And never more than this share of the comments on the essay. */
const OPEN_COMMENT_SHARE = 1 / 3;
/** Which kinds to open, in order. Serious concerns stay locked unless nothing else is left. */
const OPEN_ORDER = ['improve', 'strong', 'improve'];
/** Longest opening of the written analysis a free grade keeps. */
const WRITTEN_ANALYSIS_CHARS = 320;

const TYPES = ['strong', 'improve', 'concern'];

function countOf(list) {
  return Array.isArray(list) ? list.length : 0;
}

function isNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Drop the rewrite from a comment; the comment itself stays. */
function stripRewrite(a) {
  const { suggestion, revised, rewrite, ...keep } = a;
  return { ...keep, suggestion: '', rewriteLocked: true };
}

/** How many comments a free grade opens out of `total`. */
function openCommentCount(total) {
  if (total <= 0) return 0;
  return Math.min(OPEN_COMMENTS, Math.max(1, Math.floor(total * OPEN_COMMENT_SHARE)));
}

/**
 * Choose the open comments: the earliest of each kind in OPEN_ORDER, then
 * whatever comes first in the essay, serious concerns last.
 * Returns the indexes into `annotations`.
 */
function pickOpenComments(annotations) {
  const order = annotations
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => a && typeof a === 'object')
    .sort((x, y) => (isNum(x.a.startIndex) ? x.a.startIndex : Infinity) - (isNum(y.a.startIndex) ? y.a.startIndex : Infinity) || x.i - y.i);
  const limit = openCommentCount(order.length);
  const picked = new Set();
  const take = (match) => {
    if (picked.size >= limit) return;
    const hit = order.find(({ a, i }) => !picked.has(i) && match(a));
    if (hit) picked.add(hit.i);
  };
  for (const type of OPEN_ORDER) take((a) => a.type === type);
  while (picked.size < limit && order.some(({ a, i }) => !picked.has(i) && a.type !== 'concern')) take((a) => a.type !== 'concern');
  while (picked.size < limit && order.some(({ i }) => !picked.has(i))) take(() => true);
  return picked;
}

/** Open comments in full (no rewrite); the rest as a place in the essay and a count. */
function splitAnnotations(annotations) {
  const list = Array.isArray(annotations) ? annotations : [];
  const picked = pickOpenComments(list);
  const open = [];
  const lockedMarks = [];
  const hidden = { total: 0, strong: 0, improve: 0, concern: 0 };
  let end = 0;
  list.forEach((a, i) => {
    if (!a || typeof a !== 'object') return;
    if (picked.has(i)) {
      open.push(stripRewrite(a));
      if (isNum(a.endIndex)) end = Math.max(end, a.endIndex);
      return;
    }
    hidden.total += 1;
    if (TYPES.includes(a.type)) hidden[a.type] += 1;
    // Where it is and the student's own words there. Not its kind, not the comment.
    lockedMarks.push({
      id: `locked-${a.id != null ? a.id : i}`,
      startIndex: isNum(a.startIndex) ? a.startIndex : null,
      endIndex: isNum(a.endIndex) ? a.endIndex : null,
      text: typeof a.text === 'string' ? a.text : '',
    });
  });
  return { open, lockedMarks, hidden, end };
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
  }
  if (scored.length >= 3) {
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

/**
 * The opening of the written analysis: any headings above the first
 * paragraph, then that paragraph cut at the end of a sentence.
 */
function trimWrittenAnalysis(text) {
  if (typeof text !== 'string' || !text.trim()) return text;
  const kept = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (kept.length) kept.push('');
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) {
      kept.push(line);
      continue;
    }
    let paragraph = trimmed;
    if (paragraph.length > WRITTEN_ANALYSIS_CHARS) {
      const head = paragraph.slice(0, WRITTEN_ANALYSIS_CHARS);
      const ends = [...head.matchAll(/[.!?]["”’')\]]*(?=\s|$)/g)];
      const last = ends[ends.length - 1];
      paragraph = last ? head.slice(0, last.index + last[0].length) : `${head.replace(/\s+\S*$/, '')}…`;
    }
    kept.push(paragraph);
    break;
  }
  return kept.join('\n').trimEnd();
}

function listFrom(annotations, type) {
  return annotations
    .filter((a) => a && a.type === type)
    .map((a) => ({ text: a.text, explanation: a.comment }));
}

/**
 * Was set on the saved analysis_results of a free account's first ever
 * essay grade between 2026-11-18 and 2026-12-05, when that one report was
 * given whole. Nothing sets it any more. Reports already marked stay
 * whole, because those students were told they would.
 */
const FREE_FULL_FLAG = 'ws_free_full';

/**
 * Redact one analysis payload. Handles both the live response
 * (camelCase extras, `rubricAlignment`) and a saved analysis_results blob
 * (`rubric_alignment`, `original_content`, strong_points etc).
 */
function redactAnalysisPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (payload[FREE_FULL_FLAG] === true) return payload;
  const annotations = Array.isArray(payload.annotations) ? payload.annotations : [];

  const { open, lockedMarks, hidden, end } = splitAnnotations(annotations);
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
    annotations: open,
    grade_rubric: rubric ?? payload.grade_rubric ?? null,
    top_suggestions: topSuggestions ? [] : payload.top_suggestions ?? null,
    result: trimWrittenAnalysis(payload.result),
    specific_rewrites: null,
    lockedFeatures: LOCKED_FEATURES,
    lockedCounts,
    preview: {
      model: 'teaser',
      // `share` and `cutoffIndex` are read by app versions from before the
      // teaser: the share of comments shown, and where the last one ends.
      share: annotations.length ? open.length / annotations.length : 0,
      cutoffIndex: end,
      open: open.length,
      total: open.length + hidden.total,
      hidden,
      lockedMarks,
      rubricScoresLocked: scoresLocked,
      rubricFeedbackLocked: feedbackLocked,
      topSuggestionsLocked: countOf(topSuggestions),
    },
    isPreview: true,
  };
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
  return out;
}

module.exports = {
  FREE_FULL_FLAG,
  LOCKED_FEATURES,
  OPEN_COMMENTS,
  isGradedFeedback,
  openCommentCount,
  redactAnalysisPayload,
  redactAnalysisRow,
};
