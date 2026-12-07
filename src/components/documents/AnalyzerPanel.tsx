import { useMemo, useState } from 'react';
import type { AnnotatorAnnotation, AnnotationType } from './analyzerExtension';
import { LockedKindChips, UnlockButton, UnlockFinePrint, type FreePreviewInfo } from '../common/FreePreviewDivider';

/* ═══════════════════════════════════════════════════════════════
   AnalyzerPanel — side panel rendered next to the editor when an
   analysis result is loaded.

   Sections (top → bottom):
     • Score card        — overall_score / grade_estimate / "View
                           rubric" expandable
     • Top suggestions   — bulleted list (collapsible, default open)
     • Annotations       — three groupings (Strengths · Improve ·
                           Concerns), each card shows the matched
                           text snippet + comment + suggestion.
                           Clicking a card scrolls the editor to
                           the matched span and highlights the card.

   Designed to inherit the full height of its parent column so it
   scrolls independently from the editor (sticky behaviour handled
   by the parent layout).
   ═══════════════════════════════════════════════════════════════ */

export interface AnalyzerResult {
  annotations: (AnnotatorAnnotation & { comment: string; suggestion: string })[];
  overallScore?: number | null;
  gradeEstimate?: string | null;
  clarityRating?: number | null;
  topSuggestions?: string[];
  /**
   * On a free report the server keeps the score of the strongest and the
   * weakest section only (`role`); the others arrive with `scoreLocked`
   * and no score. `feedbackLocked` means the written feedback was held back.
   */
  rubric?: Array<{
    category: string;
    score?: number;
    maxScore?: number;
    feedback?: string;
    bar?: number;
    scoreLocked?: boolean;
    feedbackLocked?: boolean;
    role?: 'strongest' | 'weakest';
  }>;
  /** Long-form write-up from the comprehensive analysis (markdown). */
  comprehensiveText?: string;
  /** Free report: how many top fixes the server held back. */
  lockedTopSuggestions?: number;
  /** Free report: comments the server held back. A place in the essay and a kind, no wording. */
  lockedMarks?: AnnotatorAnnotation[];
}

interface AnalyzerPanelProps {
  result: AnalyzerResult | null;
  loading: boolean;
  error: string | null;
  selectedAnnotationId: string | null;
  onAnnotationClick: (id: string) => void;
  onRerun: () => void;
  onClose: () => void;
  /** Opens the in-document Report mode (same analysis, read-only). */
  onOpenFullReport?: () => void;
  /** Fetches clean replacement prose + splices it into the editor. */
  onApplyRevision?: (annotationId: string) => void;
  /** Undoes an applied revision — restores the original text. */
  onRevertRevision?: (annotationId: string) => void;
  /** Annotation ids whose revision is currently applied — drives the
   *  "Revert" button + green card state. Reset when re-analyzing. */
  appliedAnnotationIds?: Set<string>;
  /** Annotation id whose revision is mid-flight (button spinner). */
  applyingAnnotationId?: string | null;
  /** Free plan: one-click rewrites are locked. Apply is intercepted
   *  upstream to open the upgrade. */
  revisionsLocked?: boolean;
  /** Free report: what the server held back. When set, the panel shows
   *  the open comments, then everything that is locked, by name and count. */
  preview?: FreePreviewInfo | null;
  /** Upgrade CTA. `source` says which locked block was clicked. */
  onUpgrade?: (source?: string) => void;
}

const TYPE_META: Record<AnnotationType, { label: string; chip: string; bar: string; dot: string }> = {
  strong: {
    label: 'Strong',
    chip: 'bg-[#E5F8D0] text-[#46A302] border-[#58CC02]/30',
    bar: 'bg-[#58CC02]',
    dot: 'bg-[#58CC02]',
  },
  improve: {
    label: 'Improve',
    chip: 'bg-[#FFF4E0] text-[#D97F00] border-[#FF9600]/30',
    bar: 'bg-[#FF9600]',
    dot: 'bg-[#FF9600]',
  },
  concern: {
    label: 'Concern',
    chip: 'bg-[#FFE8E8] text-[#FF4B4B] border-[#FF4B4B]/30',
    bar: 'bg-[#FF4B4B]',
    dot: 'bg-[#FF4B4B]',
  },
};

const RUBRIC_CATEGORY_STYLES: Record<string, { accent: string }> = {
  thesis_and_argument: { accent: 'border-l-[#A560E8]' },
  response_to_question: { accent: 'border-l-[#FFC800]' },
  use_of_evidence_and_textual_support: { accent: 'border-l-[#58CC02]' },
  analysis_and_critical_thinking: { accent: 'border-l-[#FF9600]' },
  organization_and_structure: { accent: 'border-l-[#1CB0F6]' },
  writing_quality_and_clarity: { accent: 'border-l-[#FF4B4B]' },
};

function rubricStyleFor(category: string) {
  return RUBRIC_CATEGORY_STYLES[category.trim().toLowerCase()] ?? RUBRIC_CATEGORY_STYLES.thesis_and_argument;
}

function LockIcon({ className = 'w-3 h-3' }: { className?: string }) {
  return (
    <svg className={`${className} shrink-0`} fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path strokeLinecap="round" d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

/* Rubric category keys arrive snake_cased from the model
   (thesis_and_argument, response_to_question…). Render them as
   clean prose. Known keys map to the same hand-tuned labels the
   full report uses; anything else is title-cased generically with
   connector words kept lowercase so it reads naturally. */
const RUBRIC_LABELS: Record<string, string> = {
  thesis_and_argument: 'Thesis & argument',
  response_to_question: 'Response to question',
  use_of_evidence_and_textual_support: 'Use of evidence & textual support',
  analysis_and_critical_thinking: 'Analysis & critical thinking',
  organization_and_structure: 'Organization & structure',
  writing_quality_and_clarity: 'Writing quality & clarity',
};
const SMALL_WORDS = new Set(['and', 'or', 'of', 'to', 'the', 'a', 'an', 'in', 'on', 'for', 'with', 'vs', 'at', 'by', 'as']);
function humanizeLabel(raw: string): string {
  if (!raw) return '';
  const key = raw.trim();
  const mapped = RUBRIC_LABELS[key.toLowerCase()];
  if (mapped) return mapped;
  const words = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .split(' ')
    .filter(Boolean);
  return words
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function ScoreCard({
  overallScore,
  gradeEstimate,
  clarityRating,
  rubric,
  onRerun,
  loading,
  teaser = false,
  onUpgrade,
}: {
  overallScore?: number | null;
  gradeEstimate?: string | null;
  clarityRating?: number | null;
  rubric?: AnalyzerResult['rubric'];
  onRerun: () => void;
  loading: boolean;
  /** Free report: only the strongest and weakest section scores arrived. */
  teaser?: boolean;
  onUpgrade?: (source?: string) => void;
}) {
  const lockedSections = teaser ? (rubric ?? []).filter((r) => r.scoreLocked || typeof r.score !== 'number').length : 0;
  return (
    <div className="rounded-2xl border-2 border-b-4 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 overflow-hidden">
      <div className="bg-gradient-to-br from-[#A560E8] to-[#7733B5] text-white px-4 py-3.5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-white/85">Estimated Academic Assessment</span>
          <button
            type="button"
            onClick={onRerun}
            disabled={loading}
            title="Re-run analysis"
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-[10px] font-extrabold uppercase tracking-wider disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {loading ? '…' : 'Re-run'}
          </button>
        </div>
        {teaser && typeof overallScore !== 'number' && !gradeEstimate ? (
          <button
            type="button"
            onClick={() => onUpgrade?.('grade')}
            className="mt-2.5 flex w-full items-center gap-3 rounded-xl bg-white/15 px-3 py-2.5 text-left transition-colors hover:bg-white/25"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border-b-[3px] border-[#D4A300] bg-[#FFC800] text-[#5B2391]">
              <LockIcon className="w-5 h-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[16px] font-black leading-tight">Your grade is locked</span>
              <span className="mt-0.5 block text-[12px] font-bold leading-snug text-white/80">Your grade and score out of 100 open with the free trial</span>
            </span>
          </button>
        ) : (
        <div className="mt-2 flex items-baseline gap-3">
          {typeof overallScore === 'number' && (
            <span className="text-2xl sm:text-3xl font-extrabold tabular-nums leading-none">
              {Math.round(overallScore)}
              <span className="text-xs font-extrabold text-white/75">/100</span>
            </span>
          )}
          {gradeEstimate && (
            <span className="ml-auto inline-flex items-center justify-center px-2.5 py-1 rounded-xl bg-[#FFC800] text-[#6B27A3] text-lg font-extrabold leading-none border-2 border-b-[3px] border-[#D4A300]">
              {gradeEstimate}
            </span>
          )}
        </div>
        )}
        {(typeof overallScore === 'number' || gradeEstimate) && (
          <p className="mt-1.5 text-[10px] font-bold text-white/70 leading-snug">
            Estimated grade & score — an AI guide for revision, not your official grade.
          </p>
        )}
      </div>
      {rubric && rubric.length > 0 && (
        <div className="px-3 py-3 space-y-2.5">
          {teaser && (
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-stone-500 dark:text-stone-400">Where the marks went</span>
              {lockedSections > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#8A48C7] dark:text-[#C9A0F0]">
                  <LockIcon /> {lockedSections} locked
                </span>
              )}
            </div>
          )}
          {rubric.map((r) => {
            const max = r.maxScore || 100;
            const style = rubricStyleFor(r.category);
            if (teaser && (r.scoreLocked || typeof r.score !== 'number')) {
              return (
                <button
                  key={r.category}
                  type="button"
                  onClick={() => onUpgrade?.('section_score')}
                  title="This section score is on Pro"
                  className={`flex w-full items-center justify-between gap-2 text-left rounded-xl border border-stone-200 dark:border-stone-700 border-l-[3px] ${style.accent} bg-stone-50 dark:bg-stone-900/80 px-3 py-2.5 hover:bg-[#FAF6FF] dark:hover:bg-stone-800/60 transition-colors`}
                >
                  <span className="text-[13px] font-bold text-stone-700 dark:text-stone-300 leading-snug">{humanizeLabel(r.category)}</span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-extrabold tabular-nums text-[#8A48C7] dark:text-[#C9A0F0]">
                    <LockIcon /> ?/{max}
                  </span>
                </button>
              );
            }
            const pct = typeof r.score === 'number' ? Math.round((r.score / max) * 100) : 0;
            const lost = typeof r.score === 'number' ? Math.round((max - r.score) * 10) / 10 : 0;
            const size = teaser ? 'text-[13px]' : 'text-[11px]';
            return (
              <div key={r.category} className={teaser ? `rounded-xl border border-stone-200 dark:border-stone-700 border-l-[3px] ${style.accent} px-3 py-2.5` : undefined}>
                {teaser && r.role && (
                  <p className={`mb-1 text-[10.5px] font-extrabold uppercase tracking-[0.14em] ${r.role === 'weakest' ? 'text-[#E0393E]' : 'text-[#46A302]'}`}>
                    {r.role === 'weakest' ? 'Your weakest section' : 'Your strongest section'}
                  </p>
                )}
                <div className={`flex justify-between ${size} font-bold text-stone-700 dark:text-stone-300 mb-1`}>
                  <span>{humanizeLabel(r.category)}</span>
                  {typeof r.score === 'number' && (
                    <span className="tabular-nums">{r.score}/{max}</span>
                  )}
                </div>
                {typeof r.score === 'number' && (
                  <div className="h-1.5 rounded-full bg-stone-100 dark:bg-stone-700 overflow-hidden">
                    <div className={`h-full rounded-full ${teaser && r.role === 'weakest' ? 'bg-[#FF4B4B]' : 'bg-[#A560E8]'}`} style={{ width: `${pct}%` }} />
                  </div>
                )}
                {r.feedback && (
                  <p className={`mt-1.5 ${teaser ? 'text-[12.5px]' : 'text-[10px]'} text-stone-600 dark:text-stone-400 leading-snug`}>{r.feedback}</p>
                )}
                {teaser && !r.feedback && r.feedbackLocked && (
                  <button
                    type="button"
                    onClick={() => onUpgrade?.('section_feedback')}
                    className="mt-2 inline-flex items-center gap-1.5 text-left text-[12.5px] font-extrabold text-[#8A48C7] hover:underline dark:text-[#C9A0F0]"
                  >
                    <LockIcon />
                    {lost > 0 ? `Why you lost ${lost} ${lost === 1 ? 'mark' : 'marks'} here` : 'Why it scored this'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {typeof clarityRating === 'number' && !teaser && (
        <div className="px-4 py-2 border-t border-stone-100 dark:border-stone-800 text-[11px] font-bold text-stone-500 dark:text-stone-400">
          Clarity rating: <span className="tabular-nums text-stone-700 dark:text-stone-200">{clarityRating}/10</span>
        </div>
      )}
    </div>
  );
}

/** A comment the free report holds back: the student's own words there, and a lock. */
function LockedCommentCard({
  mark,
  selected,
  onClick,
  onUnlock,
}: {
  mark: AnnotatorAnnotation;
  selected: boolean;
  /** Show where the comment sits in the essay. */
  onClick: () => void;
  onUnlock: () => void;
}) {
  const meta = TYPE_META[mark.type] ?? TYPE_META.improve;
  return (
    <div
      data-card-annotation-id={mark.id}
      className={`relative rounded-xl border-2 ${selected ? 'border-[#A560E8] ring-2 ring-[#A560E8]/30' : 'border-stone-200 dark:border-stone-700'} bg-white dark:bg-stone-900 overflow-hidden`}
    >
      <div className={`absolute left-0 top-0 bottom-0 w-1 ${meta.bar}`} aria-hidden />
      <button
        type="button"
        onClick={onClick}
        title="Show where this is in your essay"
        className="flex w-full items-start gap-2.5 p-3 pb-2 text-left transition-colors hover:bg-[#F3EAFF] dark:hover:bg-stone-800/60"
      >
        <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#F3EAFF] text-[#7733B5] dark:bg-[#A560E8]/20 dark:text-[#C9A0F0]">
          <LockIcon />
        </span>
        <span className="min-w-0">
          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-extrabold uppercase tracking-wider ${meta.chip}`}>
            <span className={`inline-block w-1.5 h-1.5 rounded-full ${meta.dot}`} aria-hidden />
            {meta.label}
          </span>
          <span className="mt-1 block text-[12.5px] italic text-stone-600 dark:text-stone-300 leading-snug line-clamp-2">
            {mark.text ? <>&ldquo;{mark.text}&rdquo;</> : 'A comment on your essay'}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={onUnlock}
        className="block w-full px-3 pb-2.5 pl-[46px] text-left text-[12.5px] font-extrabold text-[#8A48C7] hover:underline dark:text-[#C9A0F0]"
      >
        Unlock this comment
      </button>
    </div>
  );
}

function AnnotationCard({
  ann,
  selected,
  applied,
  applying,
  onClick,
  onApply,
  onRevert,
  applyLocked = false,
  roomy = false,
}: {
  ann: AnalyzerResult['annotations'][number];
  selected: boolean;
  applied: boolean;
  applying: boolean;
  onClick: () => void;
  onApply?: () => void;
  onRevert?: () => void;
  /** Free plan: Apply revision is Pro-only for the whole document. */
  applyLocked?: boolean;
  /** Free report: only a few comments are open, so each gets larger type. */
  roomy?: boolean;
}) {
  const meta = TYPE_META[ann.type] ?? TYPE_META.improve;
  const fixable = ann.type === 'improve' || ann.type === 'concern';
  // Only "improve" / "concern" cards have an Apply button — strong
  // points have no rewrite to apply. On the free preview the button
  // stays as an upgrade cue even though the fix itself was held back.
  const canApply = !!onApply && fixable && (applyLocked || !!ann.suggestion?.trim());
  return (
    <div
      data-card-annotation-id={ann.id}
      className={`relative w-full rounded-xl border-2 ${selected ? 'border-[#A560E8] ring-2 ring-[#A560E8]/30' : applied ? 'border-[#58CC02]/40 bg-[#E5F8D0]/30 dark:bg-[#58CC02]/10' : 'border-stone-200 dark:border-stone-700'} bg-white dark:bg-stone-900 transition-all overflow-hidden`}
    >
      <div className={`absolute left-0 top-0 bottom-0 w-1 rounded-l-md ${meta.bar}`} aria-hidden />
      <button
        type="button"
        onClick={onClick}
        className="block w-full text-left p-3 pl-3.5 hover:bg-stone-50 dark:hover:bg-stone-800/50 transition-colors"
      >
        <div className="flex items-start gap-2 mb-1.5">
          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[9px] font-extrabold uppercase tracking-wider ${meta.chip}`}>
            <span className={`inline-block w-1.5 h-1.5 rounded-full ${meta.dot}`} aria-hidden />
            {meta.label}
          </span>
          {applied && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#E5F8D0] text-[#46A302] border border-[#58CC02]/30 text-[9px] font-extrabold uppercase tracking-wider">
              <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" strokeWidth={3.5} viewBox="0 0 24 24" aria-hidden><polyline points="20 6 9 17 4 12" /></svg>
              Applied
            </span>
          )}
        </div>
        {ann.text && (
          <p className={`${roomy ? 'text-[12.5px]' : 'text-[11px]'} italic text-stone-500 dark:text-stone-400 mb-1.5 line-clamp-2 leading-snug`}>"{ann.text}"</p>
        )}
        <p className={`${roomy ? 'text-[13.5px]' : 'text-[12px]'} font-bold text-stone-800 dark:text-stone-100 leading-snug`}>
          {ann.comment}
        </p>
        {ann.suggestion && (
          <p className="mt-1 text-[11px] text-stone-600 dark:text-stone-300 leading-snug">
            <span className="font-extrabold text-[#A560E8]">Try:</span> {ann.suggestion}
          </p>
        )}
      </button>
      {canApply && (
        <div className="px-3 pl-3.5 pb-2.5 -mt-1 flex items-center justify-end gap-1.5">
          {applied ? (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onRevert?.(); }}
              title="Undo this revision and restore the original text"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-extrabold uppercase tracking-wider border-2 border-b-[3px] border-stone-300 dark:border-stone-600 bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 hover:bg-stone-50 dark:hover:bg-stone-800 active:border-b-2 active:translate-y-0.5 transition-all"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v6h6" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-7 3.3L3 13" />
              </svg>
              Revert
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onApply?.(); }}
              disabled={applying}
              title={applyLocked ? 'Pro feature — see what one-click revisions do' : undefined}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-extrabold uppercase tracking-wider border-2 border-b-[3px] active:border-b-2 active:translate-y-0.5 transition-all ${
                applying
                  ? 'bg-[#A560E8]/70 text-white border-[#7733B5] cursor-wait'
                  : 'bg-[#A560E8] hover:bg-[#8A48C7] text-white border-[#7733B5]'
              }`}
            >
              {applying ? (
                <>
                  <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden>
                    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity={0.3} strokeWidth={3} />
                    <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" strokeWidth={3} strokeLinecap="round" />
                  </svg>
                  Revising…
                </>
              ) : applyLocked ? (
                <>
                  <LockIcon />
                  Fix it for me
                  <span className="ml-0.5 px-1 py-px rounded bg-white/25 text-[8px] leading-none tracking-wide">PRO</span>
                </>
              ) : (
                <>
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden><polyline points="20 6 9 17 4 12" /></svg>
                  Apply revision
                </>
              )}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function AnalyzerPanel({
  result,
  loading,
  error,
  selectedAnnotationId,
  onAnnotationClick,
  onRerun,
  onClose,
  onOpenFullReport,
  onApplyRevision,
  onRevertRevision,
  appliedAnnotationIds,
  applyingAnnotationId,
  revisionsLocked = false,
  preview = null,
  onUpgrade,
}: AnalyzerPanelProps) {
  // Group annotations by type for the three sections.
  const grouped = useMemo(() => {
    const out: Record<AnnotationType, AnalyzerResult['annotations']> = { strong: [], improve: [], concern: [] };
    if (!result) return out;
    for (const a of result.annotations ?? []) {
      const bucket = out[a.type] ?? out.improve;
      bucket.push(a);
    }
    return out;
  }, [result]);

  // Free report: a few comments are open and the rest are locked.
  const teaser = revisionsLocked && !!preview;
  const lockedMarks = (teaser && result?.lockedMarks) || [];
  const [showAllLocked, setShowAllLocked] = useState(false);
  const LOCKED_SHOWN = 4;
  // A locked card picked from the essay must be on screen to scroll to.
  const selectedIsHiddenLocked = !!selectedAnnotationId && lockedMarks.slice(LOCKED_SHOWN).some((m) => m.id === selectedAnnotationId);
  const visibleLocked = showAllLocked || selectedIsHiddenLocked ? lockedMarks : lockedMarks.slice(0, LOCKED_SHOWN);
  const lockedFixes = teaser ? (preview?.topSuggestionsLocked || result?.lockedTopSuggestions || 0) : 0;
  const openCount = (result?.annotations ?? []).length;

  return (
    <div className="flex flex-col h-full bg-stone-50/60 dark:bg-stone-950">
      {/* Header bar — sticky over the scrollable content */}
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 px-4 py-3 border-b border-stone-200 dark:border-stone-800 bg-white/95 dark:bg-stone-900/95 backdrop-blur shrink-0">
        <div className="min-w-0">
          <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-[#A560E8]">Feedback</p>
          <p className="text-[13px] font-bold text-stone-800 dark:text-stone-100 truncate">Professor-style analysis</p>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {onOpenFullReport && result && !revisionsLocked && (
            <button
              type="button"
              onClick={onOpenFullReport}
              title="Open the full read-only report"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F3EAFF] hover:bg-[#A560E8]/20 text-[#7733B5] dark:bg-[#A560E8]/15 dark:hover:bg-[#A560E8]/25 dark:text-[#C390F2] text-[10px] font-extrabold uppercase tracking-wider border border-[#A560E8]/30 transition-colors"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" strokeWidth={2.25} viewBox="0 0 24 24" aria-hidden><path strokeLinecap="round" strokeLinejoin="round" d="M14 3h7m0 0v7m0-7L10 14M5 5h6v2H7v10h10v-4h2v6H5z" /></svg>
              Report
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close feedback panel"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 dark:hover:text-stone-200 dark:hover:bg-stone-800 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.25} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 space-y-4">
        {/* Loading state — the full animated treatment, shown for
            EVERY analysis (first run and re-analyze alike). */}
        {loading && (
          <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
            <p className="text-[12px] font-extrabold text-[#8A48C7] dark:text-[#C9A0F0]">Analyzing your essay…</p>
          </div>
        )}

        {/* Error state */}
        {error && !loading && (
          <div className="rounded-xl border-2 border-[#FF4B4B]/40 bg-[#FFE8E8] px-3 py-2.5 text-[12px] font-bold text-[#FF4B4B]">
            {error}
            <button type="button" onClick={onRerun} className="ml-2 underline font-extrabold">
              Try again
            </button>
          </div>
        )}

        {/* Result — hidden while (re)analyzing so the animation owns
            the panel; the prior result returns once it lands. */}
        {result && !loading && (
          <>
            <div>
              <ScoreCard
                overallScore={result.overallScore}
                gradeEstimate={result.gradeEstimate}
                clarityRating={result.clarityRating}
                rubric={result.rubric}
                onRerun={onRerun}
                loading={loading}
                teaser={teaser}
                onUpgrade={onUpgrade}
              />
            </div>

            {result.topSuggestions && result.topSuggestions.length > 0 && (
              <div className="relative rounded-2xl border-2 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 px-4 py-3 overflow-hidden">
                <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-[#A560E8] mb-2">Top suggestions</p>
                <ul className="space-y-1.5">
                  {result.topSuggestions.map((s, i) => (
                    <li key={i} className="flex gap-2 text-[12px] font-bold text-stone-700 dark:text-stone-300 leading-snug">
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-[#A560E8] text-white text-[9px] font-extrabold mt-0.5" aria-hidden>
                        {i + 1}
                      </span>
                      <span>{s}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {teaser && openCount > 0 && (
              <p className="px-1 text-[11px] font-extrabold uppercase tracking-[0.14em] text-stone-500 dark:text-stone-400">
                Feedback on the first quarter · {openCount} {openCount === 1 ? 'comment' : 'comments'}
              </p>
            )}

            {/* Annotation groups. On a free report these are the few
                open comments; the locked ones follow below. */}
            <div>
              {(['concern', 'improve', 'strong'] as AnnotationType[]).map((type) => {
                const list = grouped[type];
                if (!list.length) return null;
                const meta = TYPE_META[type];
                return (
                  <div key={type} className="mb-4">
                    <div className="flex items-center gap-2 mb-2 px-1">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-extrabold uppercase tracking-wider ${meta.chip}`}>
                        <span className={`inline-block w-1.5 h-1.5 rounded-full ${meta.dot}`} aria-hidden />
                        {meta.label}
                      </span>
                      <span className="text-[11px] font-bold text-stone-500 dark:text-stone-400 tabular-nums">{list.length}</span>
                    </div>
                    <div className="space-y-2">
                      {list.map((ann) => (
                        <AnnotationCard
                          key={ann.id}
                          ann={ann}
                          selected={ann.id === selectedAnnotationId}
                          applied={appliedAnnotationIds?.has(ann.id) ?? false}
                          applying={applyingAnnotationId === ann.id}
                          onClick={() => onAnnotationClick(ann.id)}
                          onApply={onApplyRevision ? () => onApplyRevision(ann.id) : undefined}
                          onRevert={onRevertRevision ? () => onRevertRevision(ann.id) : undefined}
                          applyLocked={revisionsLocked}
                          roomy={teaser}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Free report: everything after the first quarter, in real numbers. */}
            {teaser && preview && (
              <button
                type="button"
                onClick={() => onUpgrade?.('locked_summary')}
                className="block w-full rounded-2xl border-2 border-b-4 border-[#D9C2F2] bg-[#F3EAFF] px-4 py-4 text-left transition-colors hover:bg-[#EADCFB] dark:border-[#8A48C7]/50 dark:bg-[#A560E8]/12"
              >
                <span className="flex items-center gap-2.5 text-[17px] font-black leading-tight text-[#5B2391] dark:text-[#DCC2F7]">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border-b-[3px] border-[#D4A300] bg-[#FFC800] text-[#5B2391]">
                    <LockIcon className="w-4 h-4" />
                  </span>
                  The rest of your essay
                </span>
                {preview.hidden.total > 0 && (
                  <>
                    <span className="mt-2 block text-[14px] font-bold leading-snug text-stone-700 dark:text-stone-200">
                      {preview.hidden.total} more {preview.hidden.total === 1 ? 'comment' : 'comments'} after the first quarter:
                    </span>
                    <span className="mt-2 block">
                      <LockedKindChips hidden={preview.hidden} />
                    </span>
                  </>
                )}
                <span className="mt-3 block space-y-1.5 text-[13px] font-bold leading-snug text-stone-700 dark:text-stone-200">
                  {[
                    preview.gradeLocked ? 'Your grade and score out of 100' : '',
                    preview.hidden.total > 0 ? 'What each comment says, with its fix' : '',
                    preview.rubricScoresLocked > 0 ? `${preview.rubricScoresLocked} more section ${preview.rubricScoresLocked === 1 ? 'score' : 'scores'}, with feedback` : '',
                    lockedFixes > 0 ? `Your top ${lockedFixes} ${lockedFixes === 1 ? 'fix' : 'fixes'}, in order` : '',
                    'One-click rewrites and the full written report',
                  ].filter(Boolean).map((line) => (
                    <span key={line} className="flex items-start gap-2">
                      <span className="mt-0.5 text-[#8A48C7] dark:text-[#C9A0F0]"><LockIcon /></span>
                      <span>{line}</span>
                    </span>
                  ))}
                </span>
              </button>
            )}

            {/* Free report: the locked comments, each with the student's
                own line so they can see exactly what was flagged. */}
            {teaser && lockedMarks.length > 0 && (
              <div>
                <p className="mb-2 px-1 text-[11px] font-extrabold uppercase tracking-[0.14em] text-[#8A48C7] dark:text-[#C9A0F0]">
                  {lockedMarks.length} locked {lockedMarks.length === 1 ? 'comment' : 'comments'}
                </p>
                <div className="space-y-2">
                  {visibleLocked.map((mark) => (
                    <LockedCommentCard
                      key={mark.id}
                      mark={mark}
                      selected={mark.id === selectedAnnotationId}
                      onClick={() => onAnnotationClick(mark.id)}
                      onUnlock={() => onUpgrade?.('locked_comment')}
                    />
                  ))}
                </div>
                {visibleLocked.length < lockedMarks.length && (
                  <button
                    type="button"
                    onClick={() => setShowAllLocked(true)}
                    className="mt-2 w-full rounded-xl border-2 border-[#E4D4F8] bg-white px-3 py-2.5 text-[13px] font-extrabold text-[#7733B5] hover:bg-[#FBF8FF] dark:border-stone-700 dark:bg-stone-900 dark:text-[#C9A0F0]"
                  >
                    Show {lockedMarks.length - visibleLocked.length} more locked
                  </button>
                )}
              </div>
            )}

            {teaser && lockedFixes > 0 && (
              <button
                type="button"
                onClick={() => onUpgrade?.('top_fixes')}
                className="block w-full text-left rounded-2xl border-2 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 px-4 py-3.5 hover:border-[#A560E8]/50 transition-colors"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-black text-stone-900 dark:text-stone-50">
                    Your top {lockedFixes} {lockedFixes === 1 ? 'fix' : 'fixes'}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#8A48C7] dark:text-[#C9A0F0]">
                    <LockIcon /> Locked
                  </span>
                </span>
                <span className="mt-1 block text-[13px] font-bold leading-snug text-stone-600 dark:text-stone-300">
                  The changes that would move this grade the most, in the order to make them.
                </span>
                <span className="mt-2.5 block space-y-1.5" aria-hidden>
                  {Array.from({ length: Math.min(lockedFixes, 5) }, (_, i) => (
                    <span key={i} className="flex items-center gap-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[#A560E8] text-white text-[10px] font-extrabold">{i + 1}</span>
                      <span className="h-2.5 flex-1 rounded-full bg-stone-200 dark:bg-stone-700" style={{ maxWidth: `${88 - (i % 3) * 14}%` }} />
                    </span>
                  ))}
                </span>
              </button>
            )}

            {openCount === 0 && lockedMarks.length === 0 && (
              <div className="text-center py-8 text-[12px] text-stone-500 dark:text-stone-400">
                No specific annotations on this draft.
              </div>
            )}
          </>
        )}

        {/* Empty initial state */}
        {!loading && !error && !result && (
          <div className="text-center py-12 px-2">
            <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-[#F3EAFF] flex items-center justify-center">
              <svg className="w-6 h-6 text-[#A560E8]" fill="currentColor" viewBox="0 0 24 24" aria-hidden>
                <path d="M12 2l2.4 7.4H22l-6.2 4.5 2.4 7.4L12 16.8l-6.2 4.5 2.4-7.4L2 9.4h7.6z" />
              </svg>
            </div>
            <p className="text-[13px] font-extrabold text-stone-700 dark:text-stone-200">Run an analysis</p>
            <p className="mt-1 text-[11px] text-stone-500 dark:text-stone-400 mb-4">Click <span className="font-extrabold text-[#A560E8]">Analyze</span> in the editor toolbar to see professor-style feedback here.</p>
          </div>
        )}
      </div>

      {/* Free plan: the upgrade stays in reach while scrolling the notes. */}
      {revisionsLocked && result && !loading && onUpgrade && (
        <div className="shrink-0 border-t border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 pt-3.5 pb-3.5">
          <UnlockButton onClick={() => onUpgrade('panel_footer')} className="w-full" size="md" />
          <UnlockFinePrint className="mt-2 text-center text-stone-500 dark:text-stone-400" />
        </div>
      )}

    </div>
  );
}
