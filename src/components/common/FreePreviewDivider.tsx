import { useEffect, useRef, type ReactNode } from 'react';
import { useTrialOffer } from '../../hooks/useTrialOffer';

/** Older payloads (2026-12-05): a locked comment's place in the essay. The current cut sends none. */
export interface LockedMark {
  id: string;
  type: 'strong' | 'improve' | 'concern';
  startIndex: number | null;
  endIndex: number | null;
  text: string;
}

/** What the server says about the locked part of a free grade (analysisRedaction.js). */
export interface FreePreviewInfo {
  /** Share of the essay marked in full (0.25). */
  share: number;
  /** Plain-text offset where the open feedback ends. */
  cutoffIndex: number;
  /** Comments shown in full, and comments on the essay altogether. */
  open: number;
  total: number;
  /** Comments after the cut, by kind. */
  hidden: { total: number; strong: number; improve: number; concern: number };
  /** The grade and /100 score are held back. */
  gradeLocked: boolean;
  lockedMarks: LockedMark[];
  rubricScoresLocked: number;
  rubricFeedbackLocked: number;
  topSuggestionsLocked: number;
}

export function readFreePreview(value: unknown): FreePreviewInfo | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<FreePreviewInfo> & { model?: string };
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
    gradeLocked: v.gradeLocked === true,
    lockedMarks: marks
      .filter((m): m is LockedMark => !!m && typeof m === 'object')
      .map((m, i) => ({
        id: String(m.id ?? `locked-${i}`),
        type: m.type === 'strong' || m.type === 'concern' ? m.type : 'improve',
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

export function LockIcon({ size = 16, color = 'currentColor', stroke = 2.6 }: { size?: number; color?: string; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

/**
 * The one upgrade button on a free report. Green with the darker lip, big
 * enough to be the first thing on the screen that looks pressable. Says
 * "Start my free 7-day trial" to anyone who can still start one.
 */
export function UnlockButton({
  onClick,
  label,
  size = 'lg',
  className = '',
}: {
  onClick: () => void;
  label?: string;
  size?: 'md' | 'lg';
  className?: string;
}) {
  const offer = useTrialOffer();
  const sizing = size === 'lg' ? 'min-h-[58px] px-7 text-[18px]' : 'min-h-[50px] px-5 text-[16px]';
  return (
    <button
      type="button"
      onClick={onClick}
      style={NUNITO}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-2xl border-2 border-b-[5px] border-[#46A302] bg-[#58CC02] font-black text-white transition-all hover:bg-[#61E002] active:translate-y-0.5 active:border-b-2 ${sizing} ${className}`}
    >
      <LockIcon size={size === 'lg' ? 19 : 17} />
      {label ?? offer.cta}
    </button>
  );
}

/** The fine print every unlock button carries. */
export function UnlockFinePrint({ className = '' }: { className?: string }) {
  const offer = useTrialOffer();
  return <p className={`m-0 text-[12.5px] font-bold leading-snug ${className}`} style={NUNITO}>{offer.fine}</p>;
}

/** The counts of locked comments by kind, as coloured pills. */
export function LockedKindChips({ hidden, tone = 'light', center = false }: { hidden: FreePreviewInfo['hidden']; tone?: 'light' | 'onPurple'; center?: boolean }) {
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
    <ul className={`m-0 flex list-none flex-wrap gap-2 p-0 ${center ? 'justify-center' : ''}`}>
      {items.map((i) => (
        <li key={i.label} className={`m-0 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13.5px] font-extrabold ${chip}`}>
          <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: i.dot }} />
          {i.n} {i.label}
        </li>
      ))}
    </ul>
  );
}

/** What the rest of the essay holds, in one sentence. */
function restLine(info: FreePreviewInfo): string {
  const { hidden } = info;
  const comments = hidden.total > 0
    ? `${plural(hidden.total, 'more comment', 'more comments')}${hidden.concern > 0 ? `, including ${plural(hidden.concern, 'serious concern', 'serious concerns')},` : ''}`
    : '';
  if (info.gradeLocked && comments) return `Your grade, your score and ${comments} are in the rest of your essay.`;
  if (info.gradeLocked) return 'Your grade, your score and the rest of your feedback are locked.';
  return comments ? `${comments.charAt(0).toUpperCase()}${comments.slice(1)} are in the rest of your essay.` : '';
}

/**
 * Sits above a free user's graded essay. The first thing they see when the
 * grade lands: the grade is locked, how much of the feedback they can see,
 * what is waiting in the rest, and one large button.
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
  const shownGrade = !info.gradeLocked && (grade || typeof score === 'number');
  const percent = Math.round(info.share * 100);
  return (
    <section
      aria-label="Your grade and what is locked"
      style={NUNITO}
      className="mb-4 overflow-hidden rounded-3xl border-b-[6px] border-[#5B2391] bg-gradient-to-br from-[#A560E8] to-[#7733B5] text-white"
    >
      <div className="flex flex-col gap-4 px-5 py-5 sm:px-7 sm:py-6 lg:flex-row lg:items-center lg:gap-7">
        <button
          type="button"
          onClick={onUnlock}
          title="See your grade"
          className="flex shrink-0 items-center gap-4 text-left lg:flex-col lg:gap-1.5 lg:text-center"
        >
          <span className="flex h-[88px] w-[88px] items-center justify-center rounded-3xl border-b-[5px] border-[#D4A300] bg-[#FFC800] text-[40px] font-black leading-none text-[#5B2391]">
            {shownGrade ? (grade || Math.round(score as number)) : <LockIcon size={38} color="#5B2391" stroke={2.4} />}
          </span>
          <span className="text-[13px] font-black uppercase tracking-[0.14em] text-white/85">
            {shownGrade ? 'Your grade' : 'Grade locked'}
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[25px] font-black leading-[1.12] sm:text-[29px]">
            {info.gradeLocked ? 'Your essay is graded.' : 'Your essay is marked.'}
          </h2>
          <p className="m-0 mt-2 text-[16px] font-bold leading-snug text-white/95 sm:text-[17px]">
            You can see the feedback on the first {percent}%. {restLine(info)}
          </p>
          {info.hidden.total > 0 && (
            <div className="mt-3">
              <LockedKindChips hidden={info.hidden} tone="onPurple" />
            </div>
          )}
        </div>
        <div className="shrink-0 lg:w-[300px]">
          <UnlockButton onClick={onUnlock} label="See my full grade" className="w-full" />
          <UnlockFinePrint className="mt-2 text-center text-white/85" />
        </div>
      </div>
    </section>
  );
}

/**
 * The lock in the essay itself, where the open quarter ends. Rendered into
 * the slot the editor leaves after that paragraph (analyzerExtension lock).
 */
/**
 * The big lock used wherever a free preview ends: in the essay, after the
 * open flashcards, quiz questions and lesson slides, and on locked games.
 */
export function TrialLockCard({
  title,
  body,
  extra,
  onUnlock,
  footer,
  ariaLabel = 'Locked',
  className = '',
}: {
  title: string;
  body?: string;
  /** Chips or anything else between the text and the button. */
  extra?: ReactNode;
  onUnlock: () => void;
  /** A quiet link under the fine print. */
  footer?: ReactNode;
  ariaLabel?: string;
  className?: string;
}) {
  const offer = useTrialOffer();
  return (
    <div
      className={`not-prose mx-auto w-full max-w-[620px] select-none rounded-[28px] border-2 border-b-[6px] border-[#D9C2F2] bg-white px-6 py-7 text-center dark:border-stone-700 dark:bg-stone-900 sm:px-10 sm:py-9 ${className}`}
      style={NUNITO}
      role="region"
      aria-label={ariaLabel}
    >
      <div className="mx-auto flex h-[76px] w-[76px] items-center justify-center rounded-full border-b-[5px] border-[#D4A300] bg-[#FFC800]">
        <LockIcon size={34} color="#5B2391" stroke={2.5} />
      </div>
      <h3 className="m-0 mt-5 text-[26px] font-black leading-tight text-stone-900 dark:text-stone-50 sm:text-[30px]">{title}</h3>
      {body && (
        <p className="m-0 mx-auto mt-2 max-w-[460px] text-[16px] font-bold leading-snug text-stone-600 dark:text-stone-300 sm:text-[17px]">{body}</p>
      )}
      {extra && <div className="mt-4">{extra}</div>}
      <UnlockButton onClick={onUnlock} className="mt-6 w-full sm:w-auto sm:min-w-[340px]" />
      <UnlockFinePrint className="mt-2.5 text-stone-500 dark:text-stone-400" />
      {offer.trial && (
        <p className="m-0 mt-1 text-[12.5px] font-bold text-stone-500 dark:text-stone-400">
          We email you the day before it ends.
        </p>
      )}
      {footer && <div className="mt-4">{footer}</div>}
    </div>
  );
}

/**
 * The lock in the essay itself, where the open quarter ends. Rendered into
 * the slot the editor leaves after that paragraph (analyzerExtension lock).
 */
export function EssayLockCard({
  info,
  onUnlock,
  onHideFeedback,
}: {
  info: FreePreviewInfo;
  onUnlock: () => void;
  /** Closes the feedback so the whole draft can be read and edited. */
  onHideFeedback?: () => void;
}) {
  const rest = Math.round((1 - info.share) * 100);
  return (
    <TrialLockCard
      ariaLabel="The rest of your feedback is locked"
      title={`The other ${rest}% of your essay is marked`}
      body={info.hidden.total > 0
        ? `${plural(info.hidden.total, 'more comment is', 'more comments are')} waiting below${info.gradeLocked ? ', with your grade and your score out of 100' : ''}.`
        : info.gradeLocked ? 'Your grade and your score out of 100 are waiting.' : 'The rest of your feedback is waiting.'}
      extra={info.hidden.total > 0 ? <LockedKindChips hidden={info.hidden} center /> : undefined}
      onUnlock={onUnlock}
      footer={onHideFeedback ? (
        <button
          type="button"
          onClick={onHideFeedback}
          className="text-[13px] font-extrabold text-[#7733B5] underline decoration-[#A560E8]/40 underline-offset-2 hover:decoration-[#A560E8] dark:text-[#C9A0F0]"
        >
          Hide feedback to edit your draft
        </button>
      ) : undefined}
    />
  );
}

/** How long the report must have been open before reaching the divider counts as "seen". */
const MIN_READ_MS = 12000;
/** How long the divider must stay on screen. */
const DWELL_MS = 1500;

/**
 * Sits in the essay where the open feedback ends on the older report page
 * (AnalysisPage). Free grades now open in the editor, so this is a fallback.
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
    <div ref={boxRef} className="my-6">
      <EssayLockCard info={info} onUnlock={onUnlock} />
    </div>
  );
}

/**
 * Pinned to the bottom of a free report when the feedback panel (and its
 * own unlock button) is not on screen, so the upgrade is never out of reach.
 */
export function FreeReportUnlockBar({ info, onUnlock, onDismiss }: { info: FreePreviewInfo; onUnlock: () => void; onDismiss: () => void }) {
  const { hidden } = info;
  if (hidden.total <= 0 && !info.gradeLocked) return null;
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[105] flex justify-center px-3 pb-3 sm:pb-4"
      style={NUNITO}
      role="region"
      aria-label="Unlock the rest of your report"
    >
      <div className="pointer-events-auto flex w-full max-w-[780px] items-center gap-3 rounded-3xl border-2 border-b-[5px] border-[#E4D4F8] bg-white py-2.5 pl-4 pr-2.5 shadow-[0_22px_44px_-20px_rgba(119,51,181,0.6)] dark:border-stone-700 dark:bg-stone-900">
        <span aria-hidden className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#FFC800] sm:inline-flex">
          <LockIcon size={18} color="#5B2391" />
        </span>
        <p className="m-0 min-w-0 flex-1 text-[15px] font-black leading-snug text-stone-900 sm:text-[17px] dark:text-stone-50">
          {info.gradeLocked ? 'Your grade' : 'Your feedback'}
          {hidden.total > 0 ? <> and {plural(hidden.total, 'comment', 'comments')}</> : null}
          {' '}{info.gradeLocked || hidden.total !== 1 ? 'are' : 'is'} locked
          {hidden.concern > 0 && (
            <span className="hidden text-[#E0393E] sm:inline">, {plural(hidden.concern, 'serious concern', 'serious concerns')}</span>
          )}
        </p>
        <UnlockButton onClick={onUnlock} size="md" label="Unlock" className="shrink-0 sm:hidden" />
        <UnlockButton onClick={onUnlock} size="md" className="hidden shrink-0 sm:inline-flex" />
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
