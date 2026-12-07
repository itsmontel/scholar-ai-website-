import { useState, useEffect, useRef } from 'react';
import {
  CHECKOUT_FROM_TUTORIAL_PAYWALL_KEY,
  FIRST_PAYWALL_DISCOUNT_SHOWN_KEY,
  LAST_CHANCE_PAYWALL_SHOWN_KEY,
  LAST_TUTORIAL_CHECKOUT_PLAN_KEY,
  SOFT_PAYWALL_DISMISSED_KEY,
  SOFT_PAYWALL_OPEN_KEY,
  markSoftPaywallDismissedNow,
} from '../../constants/paywallSession';
import { trackEvent } from '../../utils/analytics';
import {
  WELCOME_PROMO_CODE as CONFIG_WELCOME_PROMO_CODE,
  FLASH_FIRST_MONTH_PRICE,
  showSignupDiscount,
  TRIAL_DAYS as APP_TRIAL_DAYS,
  TRIAL_CREDITS,
  TRIAL_PRICE,
  STANDARD_MONTHLY_PRICE,
  LIST_MONTHLY_PRICE,
  LAUNCH_OFFER_ENABLED,
  LAUNCH_OFFER_LABEL,
  LAUNCH_OFFER_FOOTNOTE,
  launchSaving,
  CHECKOUT_OFFER_KEY,
} from '../../config/pricing';
import { useFlashOffer } from '../../hooks/useFlashOffer';
import type { EssayUnlockSummary } from '../../utils/paywall';
import { openVerifyEmailIfNeeded } from '../../utils/verifyEmail';
import TrialOfferModal from './TrialOfferModal';

/* ═══════════════════════════════════════════════════════════════
   SoftPaywall — Duolingo-style upsell modal.

   Three branches:
   1. showLastChance — compact "Last chance" popup after the user
      tries to dismiss the soft paywall.
   2. hard — blocking modal after the activation tutorial; sticky
      CTA at the bottom, no dismiss button.
   3. default soft — full pitch with feature checklist.

   All three share Duolingo design tokens:
   - border-2 border-b-4 cards
   - solid hex colors (#58CC02 green, #A560E8 purple, #FF9600 orange, etc.)
   - Nunito heading font
   - mascot WEBP gifs (no React mascot component)
   - active:border-b-2 active:translate-y-0.5 button press
   ═══════════════════════════════════════════════════════════════ */

interface SoftPaywallProps {
  userName: string;
  onStartTrial: () => void;
  onDismiss: () => void;
  onNavigate?: (page: string) => void;
  /** After activation tutorial: stronger "you saw the product" framing */
  variant?: 'default' | 'postTutorial';
  /**
   * Blocking overlay: no backdrop click or corner X to dismiss (user uses CTA or "Maybe later").
   * Use after the interactive tour so the paywall is the focus, not a separate pricing page.
   */
  hard?: boolean;
  /**
   * When set, overrides GET /subscriptions/trial-eligibility for "7-day trial" copy and checkout trial length.
   * Omit to fetch eligibility inside this component (default).
   */
  canStartFreeTrial?: boolean | null;
  /** Opened from a free essay preview: name what unlocks for this paper. */
  essayUnlock?: EssayUnlockSummary | null;
}

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

const FEATURES = [
  { text: 'A rewrite for every comment on this essay, applied to your draft in one click', icon: '✍️', color: '#A560E8' },
  { text: 'Check the essay against your professor’s rubric', icon: '🔓', color: '#A560E8' },
  { text: 'Walk into exams ready with full flashcards, quizzes, and study games', icon: '🎯', color: '#FF9600' },
  { text: 'Get through any reading in minutes, not evenings', icon: '📚', color: '#58CC02' },
  { text: '100 essay outlines and 500 writing helps a month', icon: '📄', color: '#FF4B4B' },
  { text: '99 credits a month for essays, study packs & citations, and unused credits roll over', icon: '⚡', color: '#FF9600' },
];

const PREMIUM_FEATURES = [
  { text: 'Everything in Pro, for your heaviest research terms', icon: '✨', color: '#FF9600' },
  { text: '199 credits a month for finals and thesis season, rolling over up to 499', icon: '📝', color: '#A560E8' },
  { text: 'Summarise every paper on your reading list, no cap', icon: '📚', color: '#58CC02' },
  { text: 'Keep every draft and source in one place (1GB storage)', icon: '💾', color: '#1CB0F6' },
  { text: 'Walk into exams ready with full flashcards, quizzes, and study games', icon: '🎯', color: '#FF9600' },
  { text: 'Know what to fix and apply it in one click', icon: '📄', color: '#FF4B4B' },
];

const SOCIAL_PROOF = [
  'Join 50k+ students already using Pro',
  'Average GPA improvement: +0.4 in the first semester',
  '#1 rated AI study platform by students',
];

const TRIAL_DAYS = APP_TRIAL_DAYS;
const PRO_MONTHLY = `$${STANDARD_MONTHLY_PRICE.pro}`;
const PREMIUM_MONTHLY = `$${STANDARD_MONTHLY_PRICE.premium}`;

// ─── NEWCUSTOMER welcome discount (new-customer first month) ─────────
// One promo code across every surface (soft paywall, pricing, billing,
// onboarding) so all of them tell the same story:
//   Pro     — $9.99 first month  (vs $39.99 anchor → save $30)
//   Premium — $19.99 first month (vs $59.99 anchor → save $40)
//
// CRITICAL: configure NEWCUSTOMER in Stripe as a 50% off coupon,
// duration "once" (first invoice only). The math:
//   Pro:     $19.99 standard × 0.5 = $9.99  ✓
//   Premium: $39.99 standard × 0.5 = $19.99 ✓
// After the first month, billing rolls over to the standard recurring
// rate (PRO_MONTHLY / PREMIUM_MONTHLY).
//
// Eligibility: users who have NEVER trialed or subscribed (checked via
// GET /subscriptions/trial-eligibility on the frontend; the backend
// re-verifies on create-checkout-session and silently strips the code
// for anyone with prior subscription history, so churned users can't
// re-subscribe at half price).
const FIRST_PAYWALL_PRO_FIRST_MONTH = '$9.99';
const FIRST_PAYWALL_PREMIUM_FIRST_MONTH = '$19.99';
const LAST_CHANCE_PRO_FIRST_MONTH = '$9.99';
const LAST_CHANCE_PREMIUM_FIRST_MONTH = '$19.99';
const LAST_CHANCE_PRO_WAS = '$39.99';
const LAST_CHANCE_PREMIUM_WAS = '$59.99';
/** Stripe promotion code applied at checkout from any non-hard
 *  soft-paywall branch, IF the central policy still allows a discount at
 *  acquisition (see src/config/pricing.ts — it currently doesn't, so
 *  `showDiscount` below is false and this goes unused). */
const WELCOME_PROMO_CODE: string | null = CONFIG_WELCOME_PROMO_CODE;

const SoftPaywall = ({
  userName,
  onStartTrial,
  onDismiss,
  onNavigate,
  variant = 'default',
  hard = false,
  canStartFreeTrial: canStartFreeTrialProp,
  essayUnlock = null,
}: SoftPaywallProps) => {
  const [checkoutPlan, setCheckoutPlan] = useState<'pro' | 'premium'>('pro');
  const [fetchedTrialEligible, setFetchedTrialEligible] = useState<boolean | null>(null);
  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [isCheckoutLoading, setIsCheckoutLoading] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [socialIndex, setSocialIndex] = useState(0);
  const [checkedFeatures, setCheckedFeatures] = useState<number[]>([]);
  const [showLastChance, setShowLastChance] = useState(false);
  /**
   * Captured at mount: whether the welcome paywall has already fired
   * once (shown + dismissed or converted). Lives on `localStorage` via
   * FIRST_PAYWALL_DISCOUNT_SHOWN_KEY. Only gates the one-shot urgency
   * badge + Last-chance pop-up — the NEWCUSTOMER first-month price
   * itself stays available to any still-eligible new customer so this
   * surface always matches pricing / billing.
   */
  const [discountAlreadyConsumed] = useState(() => {
    try {
      return localStorage.getItem(FIRST_PAYWALL_DISCOUNT_SHOWN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const intervalRef = useRef<ReturnType<typeof setInterval>>();

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
  }, []);

  useEffect(() => {
    if (canStartFreeTrialProp !== undefined && canStartFreeTrialProp !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const token = localStorage.getItem('authToken');
        if (!token) {
          if (!cancelled) setFetchedTrialEligible(false);
          return;
        }
        const res = await fetch(`${API_URL}/subscriptions/trial-eligibility`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (cancelled) return;
        if (res.ok) {
          const data = await res.json();
          setFetchedTrialEligible(data.trialEligible === true);
        } else {
          setFetchedTrialEligible(false);
        }
      } catch {
        if (!cancelled) setFetchedTrialEligible(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canStartFreeTrialProp]);

  // The 3-day trial (3 credits) is the offer for anyone who hasn't had
  // one; everyone else gets the subscribe-now copy. null eligibility
  // (still loading) shows the trial; the backend only grants it to
  // eligible accounts, so the worst case is copy, never a wrong charge.
  const showTrial = TRIAL_DAYS > 0 && (canStartFreeTrialProp ?? fetchedTrialEligible) !== false;
  // New-customer check: trial-eligibility doubles as "has never trialed
  // OR subscribed" (the endpoint backstops with hasEverSubscribed).
  // null = still loading → render the discount optimistically; the
  // backend strips NEWCUSTOMER server-side for ineligible users so an
  // optimistic UI can never produce a wrongly-discounted charge.
  const newCustomerEligible = (canStartFreeTrialProp ?? fetchedTrialEligible) !== false;
  /** True ⇒ render strike-through first-month price + apply the welcome
   *  code at checkout. Hard variant always skips it, and the central
   *  policy in src/config/pricing.ts currently reserves the discount for
   *  the cancel-flow save offer, so this is normally false. */
  const showDiscount = !hard && newCustomerEligible && showSignupDiscount(true, 'monthly');
  const flashOffer = useFlashOffer(!hard);

  useEffect(() => {
    if (hard) setShowLastChance(false);
  }, [hard]);

  useEffect(() => {
    intervalRef.current = setInterval(() => {
      setSocialIndex(i => (i + 1) % SOCIAL_PROOF.length);
    }, 3500);
    return () => clearInterval(intervalRef.current);
  }, []);

  const flashActive = showDiscount && checkoutPlan === 'pro' && flashOffer.active;
  const flashPrice = `$${FLASH_FIRST_MONTH_PRICE}`;
  const monthlyPrice = checkoutPlan === 'premium' ? PREMIUM_MONTHLY : PRO_MONTHLY;
  // The struck-through price is the real monthly price, the same anchor
  // the pricing page uses: Pro $19.99 → $9.99, Premium $39.99 → $19.99.
  const monthlyWas = monthlyPrice;
  // First soft paywall (BRANCH 3) — NEWCUSTOMER discount applied.
  // During the first-day flash offer Pro is $4.99 against the real $19.99.
  const firstPaywallFirstMonth = flashActive
    ? flashPrice
    : checkoutPlan === 'premium' ? FIRST_PAYWALL_PREMIUM_FIRST_MONTH : FIRST_PAYWALL_PRO_FIRST_MONTH;
  // Last-chance branch (BRANCH 1) — deeper one-shot discount. Anchored
  // against the original "was" price for max savings impact. Pro saves
  // $30, Premium saves $40 (vs the first-paywall $30 on Premium).
  const lastChanceFirstMonth = flashActive
    ? flashPrice
    : checkoutPlan === 'premium' ? LAST_CHANCE_PREMIUM_FIRST_MONTH : LAST_CHANCE_PRO_FIRST_MONTH;
  const lastChanceWas = flashActive
    ? PRO_MONTHLY
    : checkoutPlan === 'premium' ? LAST_CHANCE_PREMIUM_WAS : LAST_CHANCE_PRO_WAS;
  const lastChanceSavedUsd = (
    parseFloat(lastChanceWas.slice(1)) - parseFloat(lastChanceFirstMonth.slice(1))
  ).toFixed(0);
  const planName = checkoutPlan === 'premium' ? 'Premium' : 'Pro';
  const hardPaywallFeatures = checkoutPlan === 'premium' ? PREMIUM_FEATURES : FEATURES;
  const planAccent = checkoutPlan === 'premium'
    ? { color: '#FF9600', border: '#D97F00', bg: '#FFF4E0' }
    : { color: '#A560E8', border: '#8A48C7', bg: '#F3EAFF' };

  useEffect(() => {
    if (!hard) return;
    const list = checkoutPlan === 'premium' ? PREMIUM_FEATURES : FEATURES;
    setCheckedFeatures(list.map((_, i) => i));
  }, [hard, checkoutPlan]);

  useEffect(() => {
    if (hard) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    FEATURES.forEach((_, i) => {
      timers.push(setTimeout(() => setCheckedFeatures(prev => [...prev, i]), 400 + i * 120));
    });
    return () => timers.forEach(clearTimeout);
  }, [hard]);

  const handleDismiss = () => {
    if (hard) return;
    if (showDiscount) {
      try {
        localStorage.setItem(FIRST_PAYWALL_DISCOUNT_SHOWN_KEY, '1');
      } catch {
        /* ignore */
      }
    }
    try {
      localStorage.setItem(LAST_CHANCE_PAYWALL_SHOWN_KEY, '1');
    } catch {
      /* ignore */
    }
    setExiting(true);
    setTimeout(onDismiss, 350);
  };

  const handleStartTrial = async (promoCode?: string, planType: 'pro' | 'premium' = 'pro') => {
    const code = typeof promoCode === 'string' ? promoCode : undefined;

    setCheckoutError(null);
    setIsCheckoutLoading(true);
    onStartTrial();
    trackEvent('checkout_started', { source: 'soft_paywall', plan: planType, promo: code || null });

    try {
      const token = localStorage.getItem('authToken');
      const successUrl = `${window.location.origin}/dashboard?payment=success`;
      const cancelUrl = `${window.location.origin}/dashboard?payment=cancelled`;

      const res = await fetch(`${API_URL}/subscriptions/create-checkout-session`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          planType,
          billingCycle: 'monthly',
          successUrl,
          cancelUrl,
          ...(showTrial ? { trialPeriodDays: TRIAL_DAYS } : {}),
          ...(code && !showTrial ? { promoCode: code } : {}),
        }),
      });

      const data = await res.json();
      if (openVerifyEmailIfNeeded(res.status, data)) { setIsCheckoutLoading(false); return; }
      if (!res.ok) throw new Error(data.message || 'Failed to create checkout session');

      const url = data?.data?.checkoutUrl;
      if (url) {
        try {
          sessionStorage.setItem(CHECKOUT_OFFER_KEY, JSON.stringify(showTrial ? { kind: 'trial' } : { kind: 'paid', plan: planType }));
        } catch {
          /* ignore */
        }
        if (hard || variant === 'postTutorial') {
          try {
            sessionStorage.setItem(CHECKOUT_FROM_TUTORIAL_PAYWALL_KEY, '1');
            sessionStorage.setItem(LAST_TUTORIAL_CHECKOUT_PLAN_KEY, planType);
          } catch {
            /* ignore */
          }
        }
        // Treat clicking the green CTA as a soft-paywall dismissal so it
        // doesn't pop back open if the user bails on Stripe checkout and
        // lands back on the dashboard via cancelUrl. The "restore on
        // mount" effect in CompleteAcademicAIApp checks both
        // SOFT_PAYWALL_DISMISSED_KEY and the 7-day cooldown — we set
        // both here. If they pay successfully instead, the plan-change
        // effect closes the paywall anyway, so these flags are a no-op
        // in the success path. Cooldown for the StripeCancelTrialChoice
        // modal (controlled by a different key) is untouched, so the
        // "Leave checkout without subscribing?" modal still appears on
        // return from cancel.
        try {
          sessionStorage.removeItem(SOFT_PAYWALL_OPEN_KEY);
          sessionStorage.setItem(SOFT_PAYWALL_DISMISSED_KEY, '1');
        } catch {
          /* ignore */
        }
        markSoftPaywallDismissedNow();
        window.location.href = url;
      } else {
        throw new Error('No checkout URL returned');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start checkout';
      setCheckoutError(msg);
      setIsCheckoutLoading(false);
    }
  };

  const startPrimaryCheckout = () => {
    // Auto-apply NEWCUSTOMER whenever the paywall is showing the
    // discounted first-month price (eligible new customers on BRANCH 3
    // or the Last-chance pop-up). The plain-pricing variant (returning
    // / churned users) skips the coupon so Stripe charges the standard
    // price the UI is showing. Hard paywall (BRANCH 2) also skips.
    // The backend re-verifies eligibility and strips the code for
    // anyone with prior subscription history.
    const discountActive = (showDiscount || showLastChance) && !hard;
    const promo = discountActive && WELCOME_PROMO_CODE ? WELCOME_PROMO_CODE : undefined;
    if (discountActive && !WELCOME_PROMO_CODE) {
      // eslint-disable-next-line no-console
      console.warn(
        '[SoftPaywall] Discount paywall shown but WELCOME_PROMO_CODE is unset — ' +
          'Stripe will charge the regular price. Create the NEWCUSTOMER coupon in ' +
          'Stripe Dashboard and set the constant in SoftPaywall.tsx before this ships.'
      );
    }
    // Burn the welcome-discount flag if we're converting from a
    // discounted branch. After this, future paywalls render plain.
    if (discountActive) {
      try {
        localStorage.setItem(FIRST_PAYWALL_DISCOUNT_SHOWN_KEY, '1');
      } catch {
        /* ignore */
      }
    }
    void handleStartTrial(promo, checkoutPlan);
  };

  const firstName = userName?.split(' ')[0] || 'there';

  /* ─── Reusable Duolingo plan toggle ─── */
  const PlanToggle = () => (
    <div
      className="rounded-2xl border-2 border-b-4 border-[#E5E5E5] dark:border-stone-700 p-1 flex gap-1.5 bg-[#F7F7F7] dark:bg-stone-800/60"
      role="group"
      aria-label="Choose Pro or Premium"
    >
      <button
        type="button"
        onClick={() => setCheckoutPlan('pro')}
        className={`flex-1 min-w-0 rounded-xl px-3 py-2.5 text-left transition-all border-2 ${
          checkoutPlan === 'pro'
            ? 'bg-white dark:bg-stone-900 border-[#A560E8]'
            : 'border-transparent hover:bg-white/60 dark:hover:bg-stone-700/40'
        }`}
      >
        {/* Pro / Premium pills now show only the plan name — per
            user brief the strikethrough + active monthly price was
            removed so the paywall sells on the plan's value, not the
            price. The PRO_MONTHLY / PREMIUM_MONTHLY constants stay
            available higher up so the big price display + subcopy
            can still reference them. */}
        <div className="text-sm font-extrabold text-[#3C3C3C] dark:text-stone-100">Pro</div>
      </button>
      <button
        type="button"
        onClick={() => setCheckoutPlan('premium')}
        className={`flex-1 min-w-0 rounded-xl px-3 py-2.5 text-left transition-all border-2 ${
          checkoutPlan === 'premium'
            ? 'bg-white dark:bg-stone-900 border-[#FF9600]'
            : 'border-transparent hover:bg-white/60 dark:hover:bg-stone-700/40'
        }`}
      >
        <div className="text-sm font-extrabold text-[#3C3C3C] dark:text-stone-100">Premium</div>
      </button>
    </div>
  );

  /* ─── The shared green CTA button ─── */
  const PrimaryCta = () => (
    <button
      type="button"
      onClick={startPrimaryCheckout}
      disabled={isCheckoutLoading}
      className="w-full py-4 rounded-2xl bg-[#58CC02] text-white font-extrabold text-base uppercase tracking-wide border-2 border-b-4 border-[#46A302] hover:bg-[#46A302] active:border-b-2 active:translate-y-0.5 disabled:opacity-70 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2 shadow-lg"
    >
      {isCheckoutLoading ? (
        <>
          <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
          Opening checkout…
        </>
      ) : (
        <>
          {showTrial
            ? `Try everything for $${TRIAL_PRICE}`
            : showLastChance
              ? `Get ${planName} for a discounted ${lastChanceFirstMonth}`
              : showDiscount
                ? `Start ${planName} for ${firstPaywallFirstMonth}`
                : `Start ${planName} for ${monthlyPrice}/mo`}
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24" aria-hidden>
            <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
          </svg>
        </>
      )}
    </button>
  );

  // Anyone who can still start the free trial gets the trial screen: what
  // is waiting, what it unlocks and when anything is charged. Past
  // subscribers and past trials get the paid branches below.
  if (showTrial && !hard) {
    return (
      <TrialOfferModal
        firstName={firstName}
        essayUnlock={essayUnlock}
        loading={isCheckoutLoading}
        error={checkoutError}
        onStart={() => {
          trackEvent('trial_cta_clicked', { source: 'trial_offer', essay: !!essayUnlock });
          void handleStartTrial(undefined, 'pro');
        }}
        onDismiss={() => {
          try { localStorage.setItem(LAST_CHANCE_PAYWALL_SHOWN_KEY, '1'); } catch { /* ignore */ }
          onDismiss();
        }}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <div
      className={`fixed inset-0 flex items-center justify-center p-3 sm:p-5 ${
        hard ? 'z-[250]' : 'z-[110]'
      } ${exiting ? 'animate-pwOut' : visible ? 'animate-pwIn' : 'opacity-0'}`}
    >
      {/* Backdrop — non-dismissive in both modes. Per user brief the
          paywall must only close via the explicit dismiss controls
          (corner X, "Maybe later", "No thanks"). Clicking the
          backdrop is a no-op so accidental misclicks can't bounce the
          user out of the upsell. */}
      <div
        className={`absolute inset-0 backdrop-blur-sm ${hard ? 'bg-black/60' : 'bg-black/50'}`}
        aria-hidden="true"
      />

      {/* Modal shell — Duolingo card with thick green top accent.
          Always flex-col + overflow-hidden so each branch can pin its
          primary CTA in a sticky footer (no scroll-to-button needed). */}
      <div className="relative w-full max-w-3xl sm:max-w-[52rem] rounded-2xl bg-white dark:bg-stone-900 shadow-2xl border-2 border-b-4 border-[#E5E5E5] dark:border-stone-700 max-h-[min(96dvh,96vh)] flex flex-col overflow-hidden">
        {/* Top accent — thick solid green bar */}
        <div className="h-1.5 bg-[#58CC02] rounded-t-2xl shrink-0" />

        {/* Dismiss X — hidden in hard mode (checkout only). Compact:
            w-7 h-7 (28px hit area) with a 14px icon — same Duolingo
            chip style, just half the visual weight of the old w-9 h-9
            so the X doesn't pull focus from the CTA. */}
        {!hard && (
          <button
            onClick={handleDismiss}
            className="absolute top-3 right-3 z-10 w-7 h-7 flex items-center justify-center rounded-lg bg-[#F7F7F7] dark:bg-stone-800 text-stone-500 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-stone-200 dark:hover:bg-stone-700 transition-all border-2 border-b-[3px] border-[#E5E5E5] dark:border-stone-700 active:border-b-2 active:translate-y-0.5"
            aria-label="Close"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}

        {/* ═══════════════════════════════════════════════════════════
            BRANCH 1: "Last chance" — fuller pitch after first dismiss.
            User already saw BRANCH 3 (the full pitch), so this round
            stacks four persuasion levers they haven't seen yet:
              • personalized urgency ("Wait, {firstName} …")
              • loss framing (free limits return, intro price disappears)
              • price anchor with explicit savings call-out
              • stay-vs-leave visual contrast (2×2 Duolingo grid)
            Plus the rotating social-proof line and trust pills already
            used in BRANCH 3, so dismissing here feels like a real cost.
           ═══════════════════════════════════════════════════════════ */}
        {!hard && showLastChance ? (
          <>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 sm:px-8 pt-6 sm:pt-7 pb-3 animate-pwIn">
              {/* Sad mascot pleading */}
              <div className="flex justify-center mb-3.5">
                <div className="inline-flex items-center justify-center w-24 h-24 sm:w-28 sm:h-28 rounded-full border-4 border-[#FF9600] bg-[#FFF4E0]" style={{ boxShadow: '0 0 30px rgba(255,150,0,0.25)' }}>
                  <img src="/mascot-sad.webp" alt="" width={96} height={96} className="object-contain w-20 h-20 sm:w-24 sm:h-24" loading="eager" />
                </div>
              </div>

              {/* Last chance badge — final offer urgency */}
              <div className="flex justify-center mb-4">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFE8E8] border-2 border-[#FF4B4B]/40 text-[#FF4B4B] text-[10px] font-extrabold uppercase tracking-[0.18em]">
                  <span aria-hidden>⏳</span>
                  Final offer · won&apos;t come back after this
                </span>
              </div>

              {/* Plan toggle */}
              <div className="mb-4">
                <PlanToggle />
              </div>

              {/* Personalized urgent headline — leads with the price */}
              <h3
                className="text-2xl sm:text-3xl font-extrabold text-center text-[#3C3C3C] dark:text-stone-50 leading-tight mb-2"
                style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}
              >
                Wait, grab {planName} for a discounted <span style={{ color: planAccent.color }}>{lastChanceFirstMonth}</span> this month.
              </h3>

              {/* Loss-framed subcopy — one-shot offer, regular prices after */}
              <p className="text-center text-stone-500 dark:text-stone-400 text-sm sm:text-[15px] font-bold leading-relaxed mb-4 max-w-md mx-auto">
                This is the last time you&apos;ll see this price. Close the window and {planName} goes back to the regular {monthlyPrice}/mo. Try it for {lastChanceFirstMonth} this month and get the grade you deserve.
              </p>

              {/* Discount banner — anchored against the original "was" price */}
              <div
                className="relative rounded-2xl border-2 border-b-4 px-5 py-4 mb-4 mx-auto max-w-md"
                style={{ backgroundColor: planAccent.bg, borderColor: planAccent.border }}
              >
                <div className="flex items-baseline justify-center gap-2 flex-wrap mb-1">
                  <span className="text-xl sm:text-2xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2 tabular-nums">{lastChanceWas}</span>
                  <span className="text-3xl sm:text-4xl font-extrabold tabular-nums" style={{ color: planAccent.color }}>{lastChanceFirstMonth}</span>
                  <span className="text-sm font-extrabold text-[#3C3C3C] dark:text-stone-200">/ first month</span>
                </div>
                <p className="text-center text-[11px] sm:text-xs font-extrabold text-[#46A302]">
                  You save ${lastChanceSavedUsd} this month · After that, {monthlyPrice}/mo. Cancel anytime.
                </p>
              </div>

              {/* Stay vs leave — visual contrast grid */}
              <div className="grid grid-cols-2 gap-2.5 max-w-md mx-auto mb-3">
                <div className="rounded-xl bg-[#E5F8D0] dark:bg-[#58CC02]/15 border-2 border-b-[3px] border-[#46A302] px-3 py-2.5">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#46A302] mb-0.5">If you stay</p>
                  <p className="text-[12px] font-extrabold text-[#3C3C3C] dark:text-stone-100 leading-tight">
                    Every assignment checked and fixed before you hand it in
                  </p>
                </div>
                <div className="rounded-xl bg-[#FFE8E8] dark:bg-[#FF4B4B]/10 border-2 border-b-[3px] border-[#FF4B4B]/60 px-3 py-2.5">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#FF4B4B] mb-0.5">If you leave</p>
                  <p className="text-[12px] font-extrabold text-[#3C3C3C] dark:text-stone-100 leading-tight">
                    You&apos;ll see what&apos;s wrong, but not how to fix it.
                  </p>
                </div>
                <div className="rounded-xl bg-[#DDF4FF] dark:bg-[#1CB0F6]/15 border-2 border-b-[3px] border-[#1CB0F6]/70 px-3 py-2.5">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#1CB0F6] mb-0.5">Full toolkit</p>
                  <p className="text-[12px] font-extrabold text-[#3C3C3C] dark:text-stone-100 leading-tight">
                    Quizzes, flashcards, crosswords, Crater Blast &amp; Word Tower, all unlocked.
                  </p>
                </div>
                <div className="rounded-xl bg-[#F3EAFF] dark:bg-[#A560E8]/15 border-2 border-b-[3px] border-[#8A48C7] px-3 py-2.5">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#A560E8] mb-0.5">Zero risk</p>
                  <p className="text-[12px] font-extrabold text-[#3C3C3C] dark:text-stone-100 leading-tight">
                    One-click cancel anytime. No phone call, no email back-and-forth.
                  </p>
                </div>
              </div>

              {/* Rotating social proof — same ticker as the full pitch */}
              <div className="text-center h-5 overflow-hidden">
                <p
                  key={socialIndex}
                  className="text-xs font-extrabold text-[#A560E8] animate-pwSocialIn"
                >
                  {SOCIAL_PROOF[socialIndex]}
                </p>
              </div>
            </div>

            {/* Sticky footer — CTA + trust pills + demoted dismiss */}
            <div className="flex-shrink-0 border-t-2 border-[#E5E5E5] dark:border-stone-700 bg-white dark:bg-stone-900 px-6 sm:px-8 pt-4 pb-5 sm:pb-6 space-y-2.5">
              {checkoutError && (
                <div className="rounded-xl bg-[#FFE8E8] border-2 border-[#FF4B4B]/30 px-3 py-2 text-sm text-[#FF4B4B] font-bold">
                  {checkoutError}
                </div>
              )}
              <PrimaryCta />

              {/* Trust badges row */}
              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-extrabold text-stone-400 dark:text-stone-500">
                <span className="inline-flex items-center gap-1"><span className="text-[#58CC02]">✓</span> Secure checkout</span>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1"><span className="text-[#58CC02]">✓</span> Cancel anytime</span>
                <span aria-hidden>·</span>
                <span className="inline-flex items-center gap-1"><span className="text-[#58CC02]">✓</span> Money-back guarantee</span>
              </div>

              <div className="text-center">
                <button
                  onClick={handleDismiss}
                  className="text-[10px] sm:text-[11px] text-stone-400 dark:text-stone-500 font-bold underline underline-offset-2 hover:text-stone-600 dark:hover:text-stone-300 transition-colors"
                >
                  No thanks, I&apos;ll stick to the free limits
                </button>
              </div>
            </div>
          </>
        ) : hard ? (
          /* ═══════════════════════════════════════════════════════════
              BRANCH 2: Hard paywall — blocking, sticky CTA
             ═══════════════════════════════════════════════════════════ */
          <>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-8 pt-5 pb-3 space-y-4">
              {/* Mascot + speech bubble */}
              <div className="flex items-start gap-3">
                <img src="/mascot-celebrating.webp" alt="" width={64} height={64} className="object-contain w-16 h-16 shrink-0" loading="eager" />
                <div className="relative flex-1 min-w-0 rounded-2xl border-2 border-b-4 border-[#46A302] bg-[#E5F8D0] dark:bg-[#58CC02]/15 px-3.5 py-2.5 mt-2">
                  <p className="text-xs sm:text-sm font-extrabold text-[#3C3C3C] dark:text-stone-100 leading-snug">
                    Subscribe below to keep going.
                  </p>
                  <div aria-hidden className="absolute -left-1.5 top-3 w-3 h-3 bg-[#E5F8D0] dark:bg-[#58CC02]/15 border-l-2 border-b-2 border-[#46A302] rotate-45" />
                </div>
              </div>

              {/* Header */}
              <div className="text-center">
                <h2
                  className="text-2xl sm:text-3xl font-extrabold text-[#3C3C3C] dark:text-stone-50 mb-1.5 leading-tight"
                  style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}
                >
                  {variant === 'postTutorial' ? <>Get the grade you actually deserve, {firstName}.</> : <>Stop leaving marks on the table, {firstName}.</>}
                </h2>
                <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400 font-bold leading-snug">
                  {variant === 'postTutorial' ? (
                    <>{monthlyPrice}/mo. Cancel anytime.</>
                  ) : (
                    <>Upgrade to {planName}: {monthlyPrice}/mo. Cancel anytime.</>
                  )}
                </p>
              </div>

              <PlanToggle />

              {/* Price card */}
              <div className="relative rounded-2xl border-2 border-b-4 p-4 sm:p-5" style={{ backgroundColor: planAccent.bg, borderColor: planAccent.border }}>
                <div className="absolute top-3 right-3">
                  <span
                    className="px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white rounded-full border-2 border-b-2"
                    style={{ backgroundColor: planAccent.color, borderColor: planAccent.border }}
                  >
                    {planName}
                  </span>
                </div>
                <div className="pr-16 flex items-baseline gap-2 mb-0.5 flex-wrap">
                  {showTrial ? (
                    <>
                      <span className="text-4xl sm:text-5xl font-extrabold text-[#58CC02] tabular-nums">${TRIAL_PRICE}</span>
                      <span className="text-base text-[#3C3C3C] dark:text-stone-200 font-extrabold">for {TRIAL_DAYS} days</span>
                    </>
                  ) : (
                    <>
                      <span className="text-2xl sm:text-3xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2 tabular-nums">{monthlyWas}</span>
                      <span className="text-4xl sm:text-5xl font-extrabold tabular-nums" style={{ color: planAccent.color }}>{monthlyPrice}</span>
                      <span className="text-base text-[#3C3C3C] dark:text-stone-200 font-extrabold">first month</span>
                    </>
                  )}
                </div>
                <p className="text-sm text-[#3C3C3C] dark:text-stone-100 font-extrabold mb-1">
                  {showTrial ? <>{TRIAL_DAYS}-day trial · {TRIAL_CREDITS} credits · {planName}</> : <>Upgrade to {planName}</>}
                </p>
                <p className="text-[11px] sm:text-xs text-stone-500 dark:text-stone-400 mb-2.5 font-bold leading-snug">
                  {showTrial
                    ? <>Then {monthlyPrice}/mo for {checkoutPlan === 'premium' ? 199 : 99} credits if you continue. Cancel before day {TRIAL_DAYS} and you won&apos;t be charged again.</>
                    : <>{monthlyPrice}/mo · {checkoutPlan === 'premium' ? 199 : 99} credits a month · unused credits roll over. Cancel anytime.</>}
                </p>
                {checkoutPlan === 'premium' && (
                  <p className="text-[11px] sm:text-xs text-[#D97F00] font-extrabold mb-2.5 leading-snug">
                    Premium doubles your credits to 199 a month and adds a 1GB library. Details below.
                  </p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-2.5 gap-y-1.5">
                  {hardPaywallFeatures.map((feat, i) => (
                    <div key={`${checkoutPlan}-${i}`} className="flex items-start gap-1.5 min-w-0">
                      <span className="text-base flex-shrink-0 leading-none mt-0.5" aria-hidden>{feat.icon}</span>
                      <span className="text-[11px] sm:text-xs leading-tight text-[#3C3C3C] dark:text-stone-200 font-bold">{feat.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Sticky footer with CTA */}
            <div className="flex-shrink-0 border-t-2 border-[#E5E5E5] dark:border-stone-700 bg-white dark:bg-stone-900 px-5 sm:px-8 pt-4 pb-5 space-y-2">
              {checkoutError && (
                <div className="rounded-xl bg-[#FFE8E8] border-2 border-[#FF4B4B]/30 px-3 py-2 text-sm text-[#FF4B4B] font-bold">
                  {checkoutError}
                </div>
              )}
              <PrimaryCta />
              {onNavigate && (
                <p className="text-center text-[10px] text-stone-400 dark:text-stone-500 font-bold leading-snug">
                  By continuing, you agree to our{' '}
                  <button type="button" onClick={() => onNavigate('terms')} className="text-[#1CB0F6] hover:underline font-extrabold">Terms</button>
                  {' '}and{' '}
                  <button type="button" onClick={() => onNavigate('privacy')} className="text-[#1CB0F6] hover:underline font-extrabold">Privacy Policy</button>.
                </p>
              )}
              <p className="text-[10px] text-center text-stone-400 dark:text-stone-500 font-bold">
                {showTrial ? `This step can't be skipped — start your $${TRIAL_PRICE} trial to continue.` : "This step can't be skipped — subscribe to continue."}
              </p>
            </div>
          </>
        ) : (
          /* ═══════════════════════════════════════════════════════════
              BRANCH 3: Soft paywall — full pitch with sticky CTA footer
             ═══════════════════════════════════════════════════════════ */
          <>
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6 sm:px-10 pt-4 sm:pt-5 pb-3">
            {/* Celebrating mascot — speech bubble removed per user
                brief; mascot kept as a Duolingo brand anchor so the
                paywall doesn't feel naked above the headline. */}
            <div className="flex justify-center mb-2 sm:mb-3">
              <img
                src="/mascot-celebrating.webp"
                alt=""
                width={88}
                height={88}
                className="object-contain w-20 h-20 sm:w-24 sm:h-24"
                loading="eager"
              />
            </div>

            {/* Header */}
            <div className="text-center mb-4">
              <h2
                className="text-2xl sm:text-[1.85rem] font-extrabold text-[#3C3C3C] dark:text-stone-50 mb-2 leading-tight"
                style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}
              >
                {essayUnlock?.locked
                  ? <>See everything holding your {essayUnlock.grade ? `${essayUnlock.grade} ` : ''}essay back, {firstName}.</>
                  : essayUnlock
                  ? <>You&apos;ve seen what to fix. Now let {planName} fix it, {firstName}.</>
                  : variant === 'postTutorial'
                    ? <>Get the grade you actually deserve, {firstName}.</>
                    : showTrial ? <>Make this your best semester yet, {firstName}.</> : <>Stop leaving marks on the table, {firstName}.</>}
              </h2>
              <p className="text-stone-500 dark:text-stone-400 text-sm sm:text-[0.9375rem] font-bold leading-relaxed">
                {essayUnlock && showTrial ? (
                  <>Unlock every note, your exact score and one-click fixes: <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">${TRIAL_PRICE} for {TRIAL_DAYS} days</span>, then {monthlyPrice}/mo. Cancel anytime.</>
                ) : essayUnlock ? (
                  showDiscount
                    ? <>Get {planName} for <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">{firstPaywallFirstMonth} your first month</span>, then {monthlyPrice}/mo. Cancel anytime.</>
                    : <>{planName} opens the rewrite behind every comment on this essay and applies them in one click. <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">{monthlyPrice}/mo</span>{LAUNCH_OFFER_ENABLED ? <> at the student launch price, not ${LIST_MONTHLY_PRICE[checkoutPlan]}</> : null}. Cancel anytime.</>
                ) : variant === 'postTutorial' ? (
                  showTrial
                    ? <>Try everything for <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">${TRIAL_PRICE}</span>: {TRIAL_DAYS} days and {TRIAL_CREDITS} credits for essay feedback, study packs and citations. Cancel anytime.</>
                    : <>{planName} shows you exactly what to fix, gets you exam-ready, and sorts your references. Cancel anytime.</>
                ) : showTrial ? (
                  <>Try {planName} for <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">${TRIAL_PRICE}</span>: {TRIAL_DAYS} days and {TRIAL_CREDITS} credits, everything unlocked. Cancel anytime.</>
                ) : showDiscount ? (
                  <>Get {planName} for <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">{firstPaywallFirstMonth} your first month</span>, then {monthlyPrice}/mo. Cancel anytime.</>
                ) : LAUNCH_OFFER_ENABLED ? (
                  <>{planName} for <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">{monthlyPrice}/mo</span>. Cancel anytime.</>
                ) : (
                  <>Subscribe to {planName}. Cancel anytime.</>
                )}
              </p>
            </div>

            {essayUnlock && (
              <div className="mb-3 rounded-2xl border-2 border-[#A560E8]/30 bg-[#F3EAFF] dark:bg-[#A560E8]/12 px-4 py-3 text-center">
                <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-[#8A48C7] dark:text-[#C9A0F0]">
                  {essayUnlock.locked ? 'Locked on' : 'Waiting in'} your {essayUnlock.grade ? `${essayUnlock.grade} ` : ''}essay
                </p>
                <div className="mt-1.5 grid grid-cols-3 gap-2">
                  {(essayUnlock.locked
                    ? [
                        { n: essayUnlock.notes, label: essayUnlock.notes === 1 ? 'comment locked' : 'comments locked' },
                        (essayUnlock.concerns ?? 0) > 0
                          ? { n: essayUnlock.concerns ?? 0, label: essayUnlock.concerns === 1 ? 'serious concern' : 'serious concerns' }
                          : { n: essayUnlock.sections, label: essayUnlock.sections === 1 ? 'section score locked' : 'section scores locked' },
                        { n: essayUnlock.fixes, label: essayUnlock.fixes === 1 ? 'top fix locked' : 'top fixes locked' },
                      ]
                    : [
                        { n: essayUnlock.notes, label: essayUnlock.notes === 1 ? 'rewrite ready' : 'rewrites ready' },
                        { n: essayUnlock.sections, label: essayUnlock.sections === 1 ? 'rubric section' : 'rubric sections' },
                        { n: essayUnlock.fixes, label: essayUnlock.fixes === 1 ? 'top fix' : 'top fixes' },
                      ]
                  ).map((item) => (
                    <div key={item.label}>
                      <p className="text-xl font-extrabold tabular-nums text-[#3C3C3C] dark:text-stone-50 leading-none">{item.n}</p>
                      <p className="mt-0.5 text-[10.5px] font-bold text-stone-500 dark:text-stone-400 leading-tight">{item.label}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="mb-3"><PlanToggle /></div>

            {/* Price card */}
            <div className="relative rounded-2xl border-2 border-b-4 p-5 sm:p-6 mb-3" style={{ backgroundColor: planAccent.bg, borderColor: planAccent.border }}>
              <div className="absolute top-3 right-3">
                <span
                  className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-white rounded-full border-2 border-b-2"
                  style={{ backgroundColor: planAccent.color, borderColor: planAccent.border }}
                >
                  {planName}
                </span>
              </div>

              {/* Urgency badge — "Save $X today only" red pill sitting
                  above the big price. Shown only on the first-ever
                  post-onboarding paywall; later paywalls keep the
                  discounted price (while eligible) but drop the
                  urgency framing since "today only" would be false. */}
              {!showTrial && flashActive && (
                <div className="mb-2.5">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FF4B4B] text-white text-[10px] font-extrabold uppercase tracking-[0.14em] border-2 border-b-[3px] border-[#D93B3B] shadow-sm tabular-nums">
                    <span aria-hidden>⏰</span>
                    First-day price · ends in {flashOffer.hours}:{flashOffer.minutes}:{flashOffer.seconds}
                  </span>
                </div>
              )}
              {!showTrial && showDiscount && !flashActive && !discountAlreadyConsumed && (
                <div className="mb-2.5">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FF4B4B] text-white text-[10px] font-extrabold uppercase tracking-[0.14em] border-2 border-b-[3px] border-[#D93B3B] shadow-sm">
                    <span aria-hidden>%</span>
                    50% off your first month
                  </span>
                </div>
              )}

              <div className="flex items-baseline gap-2 mb-1 flex-wrap">
                {showTrial ? (
                  <>
                    <span className="text-4xl sm:text-5xl font-extrabold text-[#58CC02] tabular-nums">${TRIAL_PRICE}</span>
                    <span className="text-base text-[#3C3C3C] dark:text-stone-200 font-extrabold">for {TRIAL_DAYS} days</span>
                  </>
                ) : showDiscount ? (
                  <>
                    <span className="text-2xl sm:text-3xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2 tabular-nums">{monthlyWas}</span>
                    <span className="text-4xl sm:text-5xl font-extrabold tabular-nums" style={{ color: planAccent.color }}>{firstPaywallFirstMonth}</span>
                    <span className="text-base text-[#3C3C3C] dark:text-stone-200 font-extrabold">first month</span>
                  </>
                ) : LAUNCH_OFFER_ENABLED ? (
                  <>
                    <span className="text-2xl sm:text-3xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2 decoration-[#FF4B4B] tabular-nums">${LIST_MONTHLY_PRICE[checkoutPlan]}</span>
                    <span className="text-4xl sm:text-5xl font-extrabold tabular-nums" style={{ color: planAccent.color }}>{monthlyPrice}</span>
                    <span className="text-base text-[#3C3C3C] dark:text-stone-200 font-extrabold">/ month</span>
                  </>
                ) : (
                  <>
                    <span className="text-4xl sm:text-5xl font-extrabold tabular-nums" style={{ color: planAccent.color }}>{monthlyPrice}</span>
                    <span className="text-base text-[#3C3C3C] dark:text-stone-200 font-extrabold">/ month</span>
                  </>
                )}
              </div>
              <p className="text-sm text-[#3C3C3C] dark:text-stone-100 font-extrabold mb-1">
                {showTrial
                  ? <>{TRIAL_DAYS}-day trial · {TRIAL_CREDITS} credits · {planName}</>
                  : LAUNCH_OFFER_ENABLED && !showDiscount
                    ? <>{LAUNCH_OFFER_LABEL} · save ${launchSaving(checkoutPlan)} a month</>
                    : <>Upgrade to {planName}</>}
              </p>
              <p className="text-xs text-stone-500 dark:text-stone-400 font-bold mb-4 leading-snug">
                {showTrial
                  ? <>After {TRIAL_DAYS} days: <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">{monthlyPrice}/mo</span>. Cancel before then and you won&apos;t be charged again.</>
                  : showDiscount
                    ? <>After first month: <span className="font-extrabold text-[#3C3C3C] dark:text-stone-200">{monthlyPrice}/mo</span>. Cancel anytime.</>
                    : LAUNCH_OFFER_ENABLED
                      ? <>{LAUNCH_OFFER_FOOTNOTE} Cancel anytime.</>
                      : <>Cancel anytime.</>}
              </p>
              {checkoutPlan === 'premium' && (
                <p className="text-xs text-[#D97F00] font-extrabold mb-3 leading-snug">
                  Premium adds higher usage limits and 1GB library storage.
                </p>
              )}

              {/* Features checklist — staggered fade-in. Picks the right
                  feature list based on the active plan so Premium shows
                  Premium's stats (499/mo, 1GB library, etc.) instead of
                  Pro's (99/mo). */}
              <div className="space-y-2.5">
                {(checkoutPlan === 'premium' ? PREMIUM_FEATURES : FEATURES).map((feat, i) => (
                  <div
                    key={`${checkoutPlan}-${i}`}
                    className="flex items-center gap-3"
                    style={{
                      opacity: checkedFeatures.includes(i) ? 1 : 0,
                      transform: checkedFeatures.includes(i) ? 'translateX(0)' : 'translateX(-8px)',
                      transition: 'all 0.35s cubic-bezier(0.22, 1, 0.36, 1)',
                    }}
                  >
                    <span className="text-base flex-shrink-0" aria-hidden>{feat.icon}</span>
                    <span className="text-sm text-[#3C3C3C] dark:text-stone-200 font-bold">{feat.text}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Social proof ticker — stays in the scrollable area */}
            <div className="mt-2 text-center h-5 overflow-hidden">
              <p
                key={socialIndex}
                className="text-xs font-extrabold text-[#A560E8] animate-pwSocialIn"
              >
                {SOCIAL_PROOF[socialIndex]}
              </p>
            </div>
          </div>

          {/* Sticky footer — CTA always visible, no need to scroll to find it */}
          <div className="flex-shrink-0 border-t-2 border-[#E5E5E5] dark:border-stone-700 bg-white dark:bg-stone-900 px-6 sm:px-10 pt-4 pb-4 sm:pb-5 space-y-2.5">
            {checkoutError && (
              <div className="rounded-xl bg-[#FFE8E8] border-2 border-[#FF4B4B]/30 px-3 py-2 text-sm text-[#FF4B4B] font-bold">
                {checkoutError}
              </div>
            )}
            <PrimaryCta />

            {/* Trust badges */}
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] font-extrabold text-stone-400 dark:text-stone-500">
              <span className="inline-flex items-center gap-1"><span className="text-[#58CC02]">✓</span> Secure checkout</span>
              <span aria-hidden>·</span>
              <span className="inline-flex items-center gap-1"><span className="text-[#58CC02]">✓</span> Cancel anytime</span>
              <span aria-hidden>·</span>
              <span className="inline-flex items-center gap-1"><span className="text-[#58CC02]">✓</span> Money-back</span>
            </div>

            {/* Terms */}
            {onNavigate && (
              <p className="text-center text-[11px] text-stone-400 dark:text-stone-500 font-bold">
                By continuing, you agree to our{' '}
                <button type="button" onClick={() => onNavigate('terms')} className="text-[#1CB0F6] hover:underline font-extrabold">Terms</button>
                {' '}and{' '}
                <button type="button" onClick={() => onNavigate('privacy')} className="text-[#1CB0F6] hover:underline font-extrabold">Privacy Policy</button>.
              </p>
            )}

            {/* "Maybe later" — demoted from a prominent orange button
                to a small underlined text link sitting just under the
                Terms / Privacy line. Same dismiss handler, just much
                lower visual weight so the primary CTA stays the
                obvious choice. */}
            <div className="text-center -mt-1">
              <button
                type="button"
                onClick={handleDismiss}
                className="text-[10px] sm:text-[11px] text-stone-400 dark:text-stone-500 font-bold underline underline-offset-2 hover:text-stone-600 dark:hover:text-stone-300 transition-colors"
              >
                Maybe later
              </button>
            </div>
          </div>
          </>
        )}
      </div>

      <style>{`
        @keyframes pwIn { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: scale(1); } }
        @keyframes pwOut { from { opacity: 1; } to { opacity: 0; } }
        .animate-pwIn { animation: pwIn 0.35s cubic-bezier(0.34, 1.56, 0.64, 1) forwards; }
        .animate-pwOut { animation: pwOut 0.3s ease-in forwards; }

        @keyframes pwSocialIn {
          0%   { opacity: 0; transform: translateY(8px); }
          15%  { opacity: 1; transform: translateY(0); }
          85%  { opacity: 1; transform: translateY(0); }
          100% { opacity: 0; transform: translateY(-8px); }
        }
        .animate-pwSocialIn { animation: pwSocialIn 3.5s ease-in-out forwards; }
      `}</style>
    </div>
  );
};

export default SoftPaywall;
