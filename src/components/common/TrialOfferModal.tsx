import { useEffect, useState } from 'react';
import { STANDARD_MONTHLY_PRICE, TRIAL_CREDITS, TRIAL_DAYS, TRIAL_PRICE } from '../../config/pricing';
import type { EssayUnlockSummary } from '../../utils/paywall';
import { trialEndLabel } from '../../hooks/useTrialOffer';
import { LockIcon } from './FreePreviewDivider';

const NUNITO = { fontFamily: '"Nunito", system-ui, sans-serif' } as const;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Check() {
  return (
    <span aria-hidden className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#E5F8D0] text-[#46A302]">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
    </span>
  );
}

/**
 * The free-trial offer: what is waiting in this essay, what the trial
 * unlocks, and exactly when anything is charged. Opened by every unlock
 * button for accounts that can still start a trial (SoftPaywall decides).
 */
export default function TrialOfferModal({
  firstName,
  essayUnlock,
  loading,
  error,
  onStart,
  onDismiss,
  onNavigate,
}: {
  firstName: string;
  essayUnlock?: EssayUnlockSummary | null;
  loading: boolean;
  error: string | null;
  onStart: () => void;
  onDismiss: () => void;
  onNavigate?: (page: string) => void;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => { requestAnimationFrame(() => setShown(true)); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  const monthly = `$${STANDARD_MONTHLY_PRICE.pro}`;
  const today = TRIAL_PRICE > 0 ? `$${TRIAL_PRICE}` : '$0';
  const endsOn = trialEndLabel();
  const reminderOn = trialEndLabel(TRIAL_DAYS - 1);
  const name = firstName && firstName !== 'there' ? `, ${firstName}` : '';
  const essay = essayUnlock && (essayUnlock.notes > 0 || essayUnlock.gradeLocked) ? essayUnlock : null;

  const perks = [
    'Your grade and score out of 100 on every essay',
    'Every comment and fix, all the way to the last line',
    'Whole study packs: every slide, flashcard and quiz question, the crossword and 3 games',
    'One-click rewrites, applied to your draft',
    `${TRIAL_CREDITS} credits in the trial: grade ${Math.floor(TRIAL_CREDITS / 2)} essays or make ${TRIAL_CREDITS} study packs`,
  ];

  const steps = [
    { when: 'Today', what: `Everything unlocks. You pay ${today}.`, dot: 'bg-[#58CC02]' },
    { when: reminderOn, what: 'We email you a reminder that your trial ends tomorrow.', dot: 'bg-[#FFC800]' },
    { when: endsOn, what: `Pro starts at ${monthly}/month. Cancel before then and you pay nothing.`, dot: 'bg-[#A560E8]' },
  ];

  return (
    <div className="fixed inset-0 z-[230] flex items-end justify-center p-0 sm:items-center sm:p-5" role="dialog" aria-modal="true" aria-labelledby="trial-offer-title" style={NUNITO}>
      <div className={`absolute inset-0 bg-[#2A1540]/70 transition-opacity duration-200 ${shown ? 'opacity-100' : 'opacity-0'}`} onClick={onDismiss} aria-hidden />
      <div
        className={`relative flex max-h-[96dvh] w-full max-w-[560px] flex-col overflow-hidden rounded-t-[28px] border-b-[6px] border-[#D9C2F2] bg-white transition-all duration-300 sm:rounded-[28px] dark:border-stone-700 dark:bg-stone-900 ${shown ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0'}`}
      >
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Close"
          className="absolute right-3 top-3 z-10 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {/* Header */}
          <div className="relative overflow-hidden bg-gradient-to-br from-[#A560E8] to-[#7733B5] px-6 pb-6 pt-6 text-white sm:px-8">
            <span className="inline-flex items-center rounded-full bg-[#FFC800] px-3 py-1 text-[12px] font-black uppercase tracking-[0.14em] text-[#5B2391]">
              {TRIAL_DAYS}-day free trial
            </span>
            <div className="flex items-end gap-3">
              <div className="min-w-0 flex-1">
                <h2 id="trial-offer-title" className="m-0 mt-3 text-[28px] font-black leading-[1.1] sm:text-[31px]">
                  {essay ? <>See your full grade{name}</> : <>Try Pro free for {TRIAL_DAYS} days{name}</>}
                </h2>
                <p className="m-0 mt-2 text-[16px] font-bold leading-snug text-white/90">
                  Nothing to pay today. Cancel any time before {endsOn}.
                </p>
              </div>
              <img src="/mascot-celebrating-still.webp" alt="" width={96} height={96} className="-mb-2 hidden h-24 w-24 shrink-0 object-contain sm:block" />
            </div>
          </div>

          <div className="space-y-5 px-6 py-6 sm:px-8">
            {/* What is waiting in this essay */}
            {essay && (
              <div className="rounded-2xl border-2 border-[#E4D4F8] bg-[#FBF8FF] p-4 dark:border-stone-700 dark:bg-stone-800/40">
                <p className="m-0 text-[12px] font-black uppercase tracking-[0.14em] text-[#8A48C7] dark:text-[#C9A0F0]">Waiting in your essay</p>
                <div className="mt-3 flex items-center gap-4">
                  <div className="flex h-[64px] w-[64px] shrink-0 items-center justify-center rounded-2xl border-b-4 border-[#D4A300] bg-[#FFC800]">
                    <LockIcon size={28} color="#5B2391" stroke={2.5} />
                  </div>
                  <div className="min-w-0">
                    <p className="m-0 text-[17px] font-black leading-snug text-stone-900 dark:text-stone-50">
                      {essay.gradeLocked ? 'Your grade' : 'Your feedback'}
                      {essay.notes > 0 ? <> and {plural(essay.notes, 'more comment', 'more comments')}</> : null}
                    </p>
                    <p className="m-0 mt-0.5 text-[14px] font-bold leading-snug text-stone-600 dark:text-stone-300">
                      {[
                        (essay.concerns ?? 0) > 0 ? plural(essay.concerns ?? 0, 'serious concern', 'serious concerns') : '',
                        (essay.improve ?? 0) > 0 ? `${essay.improve} that need work` : '',
                        essay.sections > 0 ? plural(essay.sections, 'section score', 'section scores') : '',
                        essay.fixes > 0 ? `your top ${plural(essay.fixes, 'fix', 'fixes')}` : '',
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* What the trial unlocks */}
            <ul className="m-0 list-none space-y-2.5 p-0">
              {perks.map((p) => (
                <li key={p} className="m-0 flex items-start gap-3 text-[15.5px] font-bold leading-snug text-stone-800 dark:text-stone-100">
                  <Check />
                  <span>{p}</span>
                </li>
              ))}
            </ul>

            {/* When anything is charged */}
            <div className="rounded-2xl border-2 border-stone-200 p-4 dark:border-stone-700">
              <p className="m-0 text-[12px] font-black uppercase tracking-[0.14em] text-stone-500 dark:text-stone-400">How the trial works</p>
              <ol className="m-0 mt-3 list-none p-0">
                {steps.map((s, i) => (
                  <li key={s.when} className="relative m-0 flex gap-3 pb-3 last:pb-0">
                    {i < steps.length - 1 && <span aria-hidden className="absolute left-[7px] top-5 h-[calc(100%-12px)] w-0.5 bg-stone-200 dark:bg-stone-700" />}
                    <span aria-hidden className={`relative mt-1 h-4 w-4 shrink-0 rounded-full border-[3px] border-white dark:border-stone-900 ${s.dot}`} />
                    <div className="min-w-0">
                      <p className="m-0 text-[14.5px] font-black text-stone-900 dark:text-stone-50">{s.when}</p>
                      <p className="m-0 text-[14px] font-bold leading-snug text-stone-600 dark:text-stone-300">{s.what}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </div>

        {/* Pinned footer: the button never scrolls away */}
        <div className="shrink-0 border-t-2 border-stone-100 bg-white px-6 pb-5 pt-4 dark:border-stone-800 dark:bg-stone-900 sm:px-8">
          {error && (
            <p className="m-0 mb-3 rounded-xl border-2 border-[#FF4B4B]/30 bg-[#FFE8E8] px-3 py-2 text-[14px] font-bold text-[#E0393E]">{error}</p>
          )}
          <button
            type="button"
            onClick={onStart}
            disabled={loading}
            className="inline-flex min-h-[60px] w-full items-center justify-center gap-2 rounded-2xl border-2 border-b-[5px] border-[#46A302] bg-[#58CC02] px-6 text-[19px] font-black text-white transition-all hover:bg-[#61E002] active:translate-y-0.5 active:border-b-2 disabled:cursor-wait disabled:opacity-75"
          >
            {loading ? 'Opening secure checkout…' : `Start my free ${TRIAL_DAYS}-day trial`}
          </button>
          <p className="m-0 mt-2.5 text-center text-[13px] font-bold leading-snug text-stone-500 dark:text-stone-400">
            Card needed to start · {today} due today · then {monthly}/month · cancel anytime in Billing
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12px] font-bold text-stone-400">
            {onNavigate && (
              <span>
                <button type="button" onClick={() => onNavigate('terms')} className="underline underline-offset-2 hover:text-stone-600">Terms</button>
                {' · '}
                <button type="button" onClick={() => onNavigate('privacy')} className="underline underline-offset-2 hover:text-stone-600">Privacy</button>
              </span>
            )}
            <button type="button" onClick={onDismiss} className="underline underline-offset-2 hover:text-stone-600">Maybe later</button>
          </div>
        </div>
      </div>
    </div>
  );
}
