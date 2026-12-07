import { useEffect, useState } from 'react';
import {
  WELCOME_DISCOUNT_AT_SIGNUP,
  WELCOME_PROMO_CODE,
  PROMO_ENDS_AT,
  TRIAL_DAYS,
  TRIAL_PRICE,
  LAUNCH_OFFER_ENABLED,
  STANDARD_MONTHLY_PRICE,
  LIST_MONTHLY_PRICE,
  launchSavingPercent,
} from '../../config/pricing';

interface PromoBannerProps {
  /** Promo code shown in the chip (also used to scope the dismissal cookie). */
  code?: string;
  /**
   * `gold` — landing reveal (Duolingo yellow #FFC800).
   * `app` — purple strip at the top of the dashboard.
   */
  variant?: 'gold' | 'app';
  onCta?: () => void;
  ctaLabel?: string;
}

/**
 * Front-door offer banner. Launch mode sells the student launch price
 * (Pro $19.99 against the $39.99 list price). Trial mode and the 50%
 * code are kept for when either is switched back on in pricing.ts.
 * Landing uses brand gold; the dashboard keeps the purple workspace strip.
 */
export default function PromoBanner({
  code = WELCOME_PROMO_CODE,
  variant = 'app',
  onCta,
  ctaLabel,
}: PromoBannerProps) {
  const trialMode = !WELCOME_DISCOUNT_AT_SIGNUP && TRIAL_DAYS > 0;
  const launchMode = !WELCOME_DISCOUNT_AT_SIGNUP && !trialMode && LAUNCH_OFFER_ENABLED;
  const label = trialMode ? 'Start free trial' : ctaLabel ?? (launchMode ? 'Claim offer' : 'Claim 50% off');
  const storageKey = launchMode
    ? `ws_promo_dismissed_${variant}_launch_${STANDARD_MONTHLY_PRICE.pro}`
    : trialMode
      ? `ws_promo_dismissed_${variant}_trial_${TRIAL_PRICE}`
      : `ws_promo_dismissed_${variant}_${code}`;

  const [dismissed, setDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });

  // Time left until the offer really ends (PROMO_ENDS_AT); the banner goes when it does.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const endsAt = Date.parse(PROMO_ENDS_AT);
  const msLeft = Number.isFinite(endsAt) ? endsAt - now : null;
  const ended = !trialMode && !launchMode && msLeft != null && msLeft <= 0;
  const timeLeft = msLeft == null || msLeft <= 0 ? null : (() => {
    const h = Math.floor(msLeft / 3_600_000);
    const d = Math.floor(h / 24);
    const m = Math.floor((msLeft % 3_600_000) / 60_000);
    return d >= 1 ? `${d}d ${h % 24}h left` : h >= 1 ? `${h}h ${m}m left` : `${m}m left`;
  })();
  const endDay = Number.isFinite(endsAt)
    ? new Date(endsAt).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/Los_Angeles' })
    : null;

  if ((!WELCOME_DISCOUNT_AT_SIGNUP && !trialMode && !launchMode) || dismissed || ended) return null;

  const handleDismiss = () => {
    try {
      localStorage.setItem(storageKey, '1');
    } catch {
      /* localStorage might be disabled */
    }
    setDismissed(true);
  };

  const isGold = variant === 'gold';
  const accent = isGold ? 'text-[#5A4500]' : 'text-[#FFD84D]';
  const regionLabel = launchMode
    ? 'Student launch price'
    : trialMode
      ? `${TRIAL_DAYS}-day free trial`
      : 'First month discount';

  return (
    <div
      role="region"
      aria-label={regionLabel}
      className={
        isGold
          ? 'relative overflow-hidden border-b-2 border-[#D4A300] bg-[#FFC800]'
          : 'sticky top-0 z-40 overflow-hidden border-b-2 border-[#7733B5] bg-gradient-to-r from-[#A560E8] via-[#8A48C7] to-[#7733B5]'
      }
    >
      {!isGold && (
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_70%_140%_at_50%_0%,rgba(255,255,255,0.16),transparent_62%)]"
          aria-hidden
        />
      )}
      <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-2 sm:py-2.5 pr-11 sm:pr-12">
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-center">
          <p
            className={`text-[12px] sm:text-[13px] font-extrabold ${isGold ? 'text-[#3C3C3C]' : 'text-white'}`}
            style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}
          >
            {launchMode ? (
              <>
                <span className={accent}>Student launch price:</span>{' '}
                Pro for{' '}
                <span className={`line-through decoration-2 ${isGold ? 'text-[#3C3C3C]/55' : 'text-white/60'}`}>
                  ${LIST_MONTHLY_PRICE.pro}
                </span>{' '}
                ${STANDARD_MONTHLY_PRICE.pro}/mo
                <span className="hidden sm:inline">
                  {' '}· save {launchSavingPercent('pro')}% while it lasts
                </span>
              </>
            ) : trialMode ? (
              <>
                <span className={accent}>{TRIAL_DAYS} days free:</span>
                {' '}every comment, your grade and one-click fixes
                <span className="hidden sm:inline"> · $0 today, cancel anytime</span>
              </>
            ) : (
            <>
            <span className={accent}>Finals deal:</span>
            {' '}<span className={isGold ? 'text-[#5A4500]' : 'text-white'}>50% off</span>
            {' '}your first month of Pro or Premium
            {' '}
            <span
              className={
                isGold
                  ? 'inline-flex items-center rounded-md border-2 border-b-[3px] border-[#D4A300] bg-white px-1.5 py-0.5 font-mono font-extrabold tracking-wide text-[11px] text-[#5A4500]'
                  : 'inline-flex items-center rounded-md border-2 border-b-[3px] border-[#5A1B8E]/40 bg-white px-1.5 py-0.5 font-mono font-extrabold tracking-wide text-[11px] text-[#7733B5]'
              }
            >
              {code}
            </span>
            {timeLeft && (
              <span className={`ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black tabular-nums ${isGold ? 'bg-[#3C3C3C] text-[#FFC800]' : 'bg-white/20 text-white'}`}>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                {endDay ? `Ends ${endDay} · ` : ''}{timeLeft}
              </span>
            )}
            </>
            )}
          </p>
          {onCta && (
            <button
              type="button"
              onClick={onCta}
              className={
                isGold
                  ? 'inline-flex items-center rounded-xl bg-[#3C3C3C] px-2.5 py-1 text-[11px] font-extrabold text-[#FFC800] hover:bg-[#2A2A2A] border-2 border-b-[3px] border-[#1A1A1A] active:border-b-2 active:translate-y-px transition-all'
                  : 'inline-flex items-center rounded-xl bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#7733B5] border-2 border-b-[3px] border-[#E9DBFF] hover:bg-[#FBF7FF] active:border-b-2 active:translate-y-px transition-all'
              }
            >
              {label}
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss promotion"
          className={
            isGold
              ? 'absolute top-1/2 right-2 sm:right-3 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-[#5A4500]/70 hover:text-[#5A4500] hover:bg-[#5A4500]/10 transition-colors'
              : 'absolute top-1/2 right-2 sm:right-3 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-white/70 hover:text-white hover:bg-white/15 transition-colors'
          }
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2.4} viewBox="0 0 24 24" aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    </div>
  );
}
