import { useEffect, useRef } from 'react';
import { UPGRADE_CTA_FOOTNOTE } from '../../config/pricing';

/** A comment the server held back: where it sits in the essay, nothing else. */
export interface LockedMark {
  id: string;
  startIndex: number | null;
  endIndex: number | null;
  text: string;
}

/** What the server says about the locked part of a free grade (analysisRedaction.js). */
export interface FreePreviewInfo {
  share: number;
  cutoffIndex: number;
  /** Comments shown in full, and comments on the essay altogether. */
  open: number;
  total: number;
  hidden: { total: number; strong: number; improve: number; concern: number };
  lockedMarks: LockedMark[];
  rubricScoresLocked: number;
  rubricFeedbackLocked: number;
  topSuggestionsLocked: number;
}

export function readFreePreview(value: unknown): FreePreviewInfo | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<FreePreviewInfo>;
  if (typeof v.cutoffIndex !== 'number' || !v.hidden || typeof v.hidden !== 'object') return null;
  const hiddenTotal = Number(v.hidden.total) || 0;
  const open = Number(v.open) || 0;
  const marks = Array.isArray(v.lockedMarks) ? v.lockedMarks : [];
  return {
    share: typeof v.share === 'number' ? v.share : 0.25,
    cutoffIndex: v.cutoffIndex,
    open,
    total: Number(v.total) || open + hiddenTotal,
    hidden: {
      total: hiddenTotal,
      strong: Number(v.hidden.strong) || 0,
      improve: Number(v.hidden.improve) || 0,
      concern: Number(v.hidden.concern) || 0,
    },
    lockedMarks: marks
      .filter((m): m is LockedMark => !!m && typeof m === 'object')
      .map((m, i) => ({
        id: String(m.id ?? `locked-${i}`),
        startIndex: typeof m.startIndex === 'number' ? m.startIndex : null,
        endIndex: typeof m.endIndex === 'number' ? m.endIndex : null,
        text: typeof m.text === 'string' ? m.text : '',
      })),
    rubricScoresLocked: Number(v.rubricScoresLocked) || 0,
    rubricFeedbackLocked: Number(v.rubricFeedbackLocked) || 0,
    topSuggestionsLocked: Number(v.topSuggestionsLocked) || 0,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const NUNITO = { fontFamily: '"Nunito", system-ui, sans-serif' } as const;

function Lock({ size = 16, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

/**
 * The one upgrade button on a free report. Green with the darker lip, big
 * enough to be the first thing on the screen that looks pressable.
 */
export function UnlockButton({
  onClick,
  label = 'Unlock my full feedback',
  size = 'lg',
  className = '',
}: {
  onClick: () => void;
  label?: string;
  size?: 'md' | 'lg';
  className?: string;
}) {
  const sizing = size === 'lg' ? 'min-h-[58px] px-7 text-[18px]' : 'min-h-[50px] px-5 text-[16px]';
  return (
    <button
      type="button"
      onClick={onClick}
      style={NUNITO}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-2xl border-2 border-b-[5px] border-[#46A302] bg-[#58CC02] font-black text-white transition-all hover:bg-[#61E002] active:translate-y-0.5 active:border-b-2 ${sizing} ${className}`}
    >
      <Lock size={size === 'lg' ? 19 : 17} />
      {label}
    </button>
  );
}

/** The counts of locked comments by kind, as coloured pills. */
export function LockedKindChips({ hidden, tone = 'light' }: { hidden: FreePreviewInfo['hidden']; tone?: 'light' | 'onPurple' }) {
  const chip = tone === 'onPurple'
    ? 'bg-white/15 text-white'
    : 'bg-white text-stone-800 border border-[#E4D4F8] dark:bg-stone-900 dark:text-stone-100 dark:border-stone-700';
  const items = [
    { n: hidden.concern, dot: '#FF4B4B', label: hidden.concern === 1 ? 'serious concern' : 'serious concerns' },
    { n: hidden.improve, dot: '#FF9600', label: hidden.improve === 1 ? 'needs work' : 'need work' },
    { n: hidden.strong, dot: '#58CC02', label: hidden.strong === 1 ? 'strong point' : 'strong points' },
  ].filter((i) => i.n > 0);
  if (!items.length) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
      {items.map((i) => (
        <li key={i.label} className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13.5px] font-extrabold ${chip}`}>
          <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: i.dot }} />
          {i.n} {i.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Sits above a free user's graded essay. It is the first thing they see
 * when the grade lands: the grade itself, what is locked on this essay in
 * real numbers, and one large button.
 */
export function FreeGradeHero({
  info,
  grade,
  score,
  onUnlock,
}: {
  info: FreePreviewInfo;
  grade?: string | null;
  score?: number | null;
  onUnlock: () => void;
}) {
  const { hidden } = info;
  const hasScore = typeof score === 'number';
  const headline = grade
    ? `You got ${/^[AEF][+-]?$/.test(grade.trim()) ? 'an' : 'a'} ${grade}. See what is holding it back.`
    : hasScore
      ? `You scored ${Math.round(score)}/100. See what is holding it back.`
      : 'Your grade is in. See what is holding it back.';
  const extras = [
    info.topSuggestionsLocked > 0 ? `your top ${plural(info.topSuggestionsLocked, 'fix', 'fixes')}` : '',
    info.rubricScoresLocked > 0 ? plural(info.rubricScoresLocked, 'section score', 'section scores') : '',
    'a rewrite for every flagged line',
  ].filter(Boolean);
  const alsoLocked = extras.length > 1 ? `${extras.slice(0, -1).join(', ')} and ${extras[extras.length - 1]}` : extras[0];
  return (
    <section
      aria-label="Your grade and what is locked"
      style={NUNITO}
      className="mb-4 overflow-hidden rounded-3xl border-b-[6px] border-[#5B2391] bg-gradient-to-br from-[#A560E8] to-[#7733B5] text-white shadow-[0_22px_44px_-24px_rgba(119,51,181,0.75)]"
    >
      <div className="flex flex-col gap-4 px-5 py-5 sm:px-7 sm:py-6 lg:flex-row lg:items-center lg:gap-7">
        {(grade || hasScore) && (
          <div className="flex shrink-0 items-center gap-4 lg:flex-col lg:gap-1.5">
            <div className="flex h-[84px] min-w-[84px] items-center justify-center rounded-3xl border-b-[5px] border-[#D4A300] bg-[#FFC800] px-3 text-[40px] font-black leading-none text-[#5B2391]">
              {grade || Math.round(score as number)}
            </div>
            {grade && hasScore && (
              <p className="m-0 text-[17px] font-black tabular-nums leading-none">
                {Math.round(score as number)}
                <span className="text-[13px] text-white/75">/100</span>
              </p>
            )}
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[24px] font-black leading-[1.15] sm:text-[28px]">{headline}</h2>
          {hidden.total > 0 && (
            <p className="m-0 mt-2 text-[16px] font-bold leading-snug text-white/95 sm:text-[17px]">
              {hidden.total} of the {plural(info.total, 'comment', 'comments')} on your essay {hidden.total === 1 ? 'is' : 'are'} locked
              {hidden.concern > 0 ? `, including ${plural(hidden.concern, 'serious concern', 'serious concerns')}` : ''}.
            </p>
          )}
          <div className="mt-3">
            <LockedKindChips hidden={hidden} tone="onPurple" />
          </div>
          <p className="m-0 mt-3 text-[14px] font-bold leading-snug text-white/85">Also locked: {alsoLocked}.</p>
        </div>
        <div className="shrink-0 lg:w-[290px]">
          <UnlockButton onClick={onUnlock} className="w-full" />
          <p className="m-0 mt-2 text-center text-[12.5px] font-bold leading-snug text-white/85">{UPGRADE_CTA_FOOTNOTE}</p>
        </div>
      </div>
    </section>
  );
}

/** How long the report must have been open before reaching the divider counts as "seen". */
const MIN_READ_MS = 12000;
/** How long the divider must stay on screen. */
const DWELL_MS = 1500;

/**
 * Sits in the essay after the last open comment on the older report page.
 * Says what is locked on the rest of the essay so the unmarked text reads
 * as "locked", not "WriteScholar only read the first page".
 */
export default function FreePreviewDivider({
  info,
  onUnlock,
  onSeen,
}: {
  info: FreePreviewInfo;
  onUnlock: () => void;
  /** Fires once, when the reader has had time with the report and the divider is on screen. */
  onSeen?: () => void;
}) {
  const { hidden } = info;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;

  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const mountedAt = Date.now();
    let timer: number | null = null;
    let fired = false;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (fired) return;
        if (entry.isIntersecting) {
          const wait = Math.max(DWELL_MS, MIN_READ_MS - (Date.now() - mountedAt));
          timer = window.setTimeout(() => {
            fired = true;
            io.disconnect();
            onSeenRef.current?.();
          }, wait);
        } else if (timer != null) {
          window.clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      if (timer != null) window.clearTimeout(timer);
    };
  }, []);

  return (
    <div
      ref={boxRef}
      className="my-6 rounded-3xl border-2 border-b-[5px] border-[#E4D4F8] bg-[#FBF8FF] p-5 text-left sm:p-6"
      style={NUNITO}
      role="note"
      aria-label="The rest of this report is part of Pro"
    >
      <div className="flex items-start gap-3">
        <span aria-hidden className="mt-0.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#F3EAFF]">
          <Lock size={18} color="#7733B5" />
        </span>
        <div className="min-w-0">
          <p className="m-0 text-[19px] font-black leading-snug text-stone-900">
            Your grade covers the whole essay. {plural(hidden.total, 'more comment is', 'more comments are')} locked.
          </p>
          <p className="m-0 mt-1 text-[15px] font-bold text-stone-600">The rest of your essay is unmarked on the free plan.</p>
        </div>
      </div>
      <div className="mt-4">
        <LockedKindChips hidden={hidden} />
      </div>
      <UnlockButton onClick={onUnlock} className="mt-5 w-full sm:w-auto" />
      <p className="m-0 mt-2 text-[12.5px] font-bold text-stone-500">{UPGRADE_CTA_FOOTNOTE}</p>
    </div>
  );
}

/**
 * Pinned to the bottom of a free report when the feedback panel (and its
 * own unlock button) is not on screen, so the upgrade is never out of reach.
 */
export function FreeReportUnlockBar({ info, onUnlock, onDismiss }: { info: FreePreviewInfo; onUnlock: () => void; onDismiss: () => void }) {
  const { hidden } = info;
  if (hidden.total <= 0) return null;
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[105] flex justify-center px-3 pb-3 sm:pb-4"
      style={NUNITO}
      role="region"
      aria-label="Unlock the rest of your report"
    >
      <div className="pointer-events-auto flex w-full max-w-[760px] items-center gap-3 rounded-3xl border-2 border-b-[5px] border-[#E4D4F8] bg-white py-2.5 pl-4 pr-2.5 shadow-[0_22px_44px_-20px_rgba(119,51,181,0.6)] dark:border-stone-700 dark:bg-stone-900">
        <span aria-hidden className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#F3EAFF] sm:inline-flex">
          <Lock size={18} color="#7733B5" />
        </span>
        <p className="m-0 min-w-0 flex-1 text-[15px] font-black leading-snug text-stone-900 sm:text-[17px] dark:text-stone-50">
          {plural(hidden.total, 'comment', 'comments')} locked
          <span className="hidden sm:inline"> on your essay</span>
          {hidden.concern > 0 && (
            <span className="text-[#E0393E]">
              , {hidden.concern} serious<span className="hidden sm:inline"> {hidden.concern === 1 ? 'concern' : 'concerns'}</span>
            </span>
          )}
        </p>
        <UnlockButton onClick={onUnlock} size="md" label="Unlock" className="shrink-0 sm:hidden" />
        <UnlockButton onClick={onUnlock} size="md" label="Unlock my full feedback" className="hidden shrink-0 sm:inline-flex" />
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Hide"
          className="inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-stone-500 hover:bg-[#F3EAFF]"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
    </div>
  );
}
