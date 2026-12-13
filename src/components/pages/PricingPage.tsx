import { useState, useEffect } from 'react';
import {
  FREE_PLAN_DESCRIPTION,
  FREE_PLAN_FEATURE_BULLETS,
  FREE_PLAN_LIMITATIONS,
  FREE_PLAN_FAQ_ANSWER,
  FREE_PLAN_SUMMARY_SHORT,
} from '../../constants/freePlanCopy';
import Header from '../common/Header';
import { WriteScholarEditorialBackgroundLayers } from '../common/WriteScholarEditorialBackground';
import Footer from '../common/Footer';
import { FIRST_MONTH_PRICE, FLASH_FIRST_MONTH_PRICE, signupPromoCode, showSignupDiscount, TRIAL_DAYS, TRIAL_PRICE, TRIAL_CREDITS, CHECKOUT_OFFER_KEY, LAUNCH_OFFER_ENABLED, LAUNCH_OFFER_LABEL, LAUNCH_OFFER_FOOTNOTE, LIST_MONTHLY_PRICE, launchSaving } from '../../config/pricing';
import { useFlashOffer } from '../../hooks/useFlashOffer';
import { CREDIT_COSTS, FREE_CREDITS, TOPUP_MONTHS, TOPUP_PACKS } from '../../config/pricing';
import { buyTopUp } from '../../utils/credits';
import { openVerifyEmailIfNeeded } from '../../utils/verifyEmail';

interface PricingPageProps {
  onNavigate: (page: string) => void;
  user: any;
  onLogout: () => void;
}

/* Welcome-discount policy lives in src/config/pricing.ts — this is an
   acquisition surface, so it only shows a discounted first month when
   that policy allows it (currently it doesn't: the trial is the offer). */

/** Holds a campaign promo code (e.g. from the winback email) across the
 *  login redirect, since lapsed users arrive signed out. */
const CAMPAIGN_PROMO_KEY = 'ws_campaign_promo';

const PricingPage = ({ onNavigate, user, onLogout }: PricingPageProps) => {
  const [billingCycle, setBillingCycle] = useState('monthly');
  const [currentPlan, setCurrentPlan] = useState<string>('free');
  const [processingPlan, setProcessingPlan] = useState<string | null>(null);
  // Logged-out visitors are treated as new customers (the discount is
  // the acquisition pitch); logged-in users get a real eligibility check.
  const [newCustomer, setNewCustomer] = useState<boolean>(true);
  const flashOffer = useFlashOffer(!!user);
  /**
   * Promo code carried in from a campaign link, e.g. the winback email's
   * /pricing?promo=COMEBACK50. Applied on top of the normal signup
   * policy: these users are by definition NOT new customers, so
   * signupPromoCode() returns nothing for them and this is the only way
   * their offer survives to checkout. The backend still validates the
   * code, so a guessed or expired one just falls back to full price.
   */
  const [campaignPromo] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('promo');
    const cleaned = (raw || '').trim().toUpperCase();
    if (cleaned && /^[A-Z0-9_-]{3,32}$/.test(cleaned)) {
      // Survive the login round-trip: a lapsed user clicking the winback
      // link is signed out, and losing their code on the way back would
      // silently charge them full price after we promised otherwise.
      try { sessionStorage.setItem(CAMPAIGN_PROMO_KEY, cleaned); } catch { /* ignore */ }
      return cleaned;
    }
    try { return sessionStorage.getItem(CAMPAIGN_PROMO_KEY); } catch { return null; }
  });

  useEffect(() => {
    if (!user) return;
    const token = localStorage.getItem('authToken');
    const base = `${import.meta.env.VITE_API_URL || 'http://localhost:3001/api'}`;
    const headers = { Authorization: `Bearer ${token}` } as const;
    let cancelled = false;

    (async () => {
      try {
        const [planRes, eligRes] = await Promise.all([
          fetch(`${base}/subscriptions/current`, { headers }),
          fetch(`${base}/subscriptions/trial-eligibility`, { headers }),
        ]);
        if (cancelled) return;
        if (planRes.ok) {
          const data = await planRes.json();
          setCurrentPlan(data.plan || 'free');
        }
        if (eligRes.ok) {
          const elig = await eligRes.json();
          setNewCustomer(elig.trialEligible === true);
        }
      } catch (error) {
        console.error('Error loading pricing subscription data:', error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user]);

  const isCurrentPlanId = (id: string) =>
    (id === 'free' && currentPlan === 'free') ||
    (id === 'pro' && currentPlan === 'pro') ||
    (id === 'premium' && currentPlan === 'premium');

  const handlePlanAction = async (planId: string) => {
    if (!user) {
      onNavigate('signup');
      return;
    }

    if (planId === 'free') return;

    setProcessingPlan(planId);

    if (currentPlan !== 'free') {
      try {
        const token = localStorage.getItem('authToken');
        const response = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3001/api'}/subscriptions/billing-portal`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            returnUrl: `${window.location.origin}/pricing`
          })
        });

        const data = await response.json();
        
        if (data.success && data.url) {
          window.location.href = data.url;
        } else {
          throw new Error(data.message || 'Failed to create billing portal session');
        }
      } catch (error) {
        console.error('Error opening billing portal:', error);
      }
    } else {
      // Free user upgrading: go straight to Stripe checkout
      try {
        const token = localStorage.getItem('authToken');
        const response = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3001/api'}/subscriptions/create-checkout-session`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
            body: JSON.stringify({
            planType: planId,
            billingCycle: billingCycle as 'monthly' | 'yearly',
            successUrl: `${window.location.origin}/dashboard?payment=success`,
            cancelUrl: `${window.location.origin}/dashboard?payment=cancelled`,
            // The free trial (TRIAL_DAYS days, $0 today). The backend drops it
            // for anyone who has trialed or paid before.
            ...(newCustomer && TRIAL_DAYS > 0 ? { trialPeriodDays: TRIAL_DAYS } : {}),
            // Trial checkout is list price after the trial. Campaign
            // codes (winback) only attach when there is no trial.
            ...(!newCustomer || TRIAL_DAYS <= 0
              ? (campaignPromo
                  ? { promoCode: campaignPromo }
                  : signupPromoCode(newCustomer, billingCycle === 'yearly' ? 'yearly' : 'monthly') ?? {})
              : {}),
          })
        });

        const data = await response.json();
        if (openVerifyEmailIfNeeded(response.status, data)) { setProcessingPlan(null); return; }
        if (data.success && data.data?.checkoutUrl) {
          try {
            sessionStorage.setItem(
              CHECKOUT_OFFER_KEY,
              JSON.stringify(newCustomer && TRIAL_DAYS > 0 ? { kind: 'trial' } : { kind: 'paid', plan: planId }),
            );
          } catch { /* ignore */ }
          window.location.href = data.data.checkoutUrl;
        } else {
          throw new Error(data.message || 'Failed to create checkout session');
        }
      } catch (error) {
        console.error('Error starting checkout:', error);
        setProcessingPlan(null);
      }
    }
  };

  const getFreePlanButtonText = () => {
    if (!user) return 'Sign up free';
    if (currentPlan === 'free') return 'Current Plan';
    return 'Switch to Free';
  };

  const handleFreePlanAction = async () => {
    if (!user) {
      onNavigate('signup');
      return;
    }
    
    if (currentPlan === 'free') return;
    
    try {
      const token = localStorage.getItem('authToken');
      const response = await fetch(`${import.meta.env.VITE_API_URL || 'http://localhost:3001/api'}/subscriptions/billing-portal`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          returnUrl: `${window.location.origin}/pricing`
        })
      });

      const data = await response.json();
      
      if (data.success && data.url) {
        window.location.href = data.url;
      } else {
        throw new Error(data.message || 'Failed to create billing portal session');
      }
    } catch (error) {
      console.error('Error opening billing portal:', error);
    }
  };

  // Credit top-ups: signed-out visitors make an account first.
  const [topUpBusy, setTopUpBusy] = useState<string | null>(null);
  const [topUpError, setTopUpError] = useState('');
  const handleTopUp = async (pack: string) => {
    if (!user) { onNavigate('signup'); return; }
    setTopUpBusy(pack);
    setTopUpError('');
    try {
      await buyTopUp(pack);
    } catch (e) {
      setTopUpError(e instanceof Error ? e.message : 'We could not start checkout. Please try again.');
      setTopUpBusy(null);
    }
  };

  const plans = [
    {
      id: 'free',
      name: 'Free',
      description: FREE_PLAN_DESCRIPTION,
      monthlyPrice: 0,
      yearlyPrice: 0,
      features: [...FREE_PLAN_FEATURE_BULLETS],
      limitations: [...FREE_PLAN_LIMITATIONS],
      popular: false,
      buttonText: getFreePlanButtonText(),
      buttonAction: handleFreePlanAction
    },
    {
      id: 'pro',
      name: 'Pro',
      description: 'Hand in your best work, every time',
      monthlyPrice: 19.99,
      yearlyPrice: 199.99,
      features: [
        'A rewrite for every comment, applied to your draft in one click',
        'Check any essay against your professor’s rubric',
        'Walk into exams ready with full flashcards, quizzes, crossword, and Crater Blast',
        'Get through any reading in minutes with the Paper Summarizer',
        'Essay writer: a coach in every paragraph, next-sentence suggestions, real sources to cite, 100 outlines and 500 writing helps a month',
        '99 credits a month: an essay check costs 2, a study pack or citation search 1 (100MB uploads)',
        'Unused credits roll over every month, up to 499'
      ],
      limitations: [],
      popular: true,
      buttonText: !user
        ? TRIAL_DAYS > 0 ? `Start ${TRIAL_DAYS}-day free trial` : 'Start Pro'
        : currentPlan === 'free'
          ? newCustomer && TRIAL_DAYS > 0 ? `Start ${TRIAL_DAYS}-day free trial` : 'Start Pro'
          : 'Switch to Pro',
      buttonAction: () => handlePlanAction('pro'),
    },
    {
      id: 'premium',
      name: 'Premium',
      description: 'For dissertation and heavy-research terms',
      monthlyPrice: 39.99,
      yearlyPrice: 399.99,
      features: [
        'Everything in Pro',
        '199 credits a month for finals, dissertations and heavy research terms',
        'Essay writer: everything in Pro, with 250 outlines and 1,000 writing helps a month',
        'Hit the 499 rollover cap twice as fast',
        'Summarise every paper on your reading list, no cap',
        'Keep every draft and source in one place with 1GB of storage'
      ],
      limitations: [],
      popular: false,
      buttonText: !user
        ? TRIAL_DAYS > 0 ? `Try Premium free for ${TRIAL_DAYS} days` : 'Start Premium'
        : currentPlan === 'free'
          ? newCustomer && TRIAL_DAYS > 0 ? `Try Premium free for ${TRIAL_DAYS} days` : 'Start Premium'
          : 'Switch to Premium',
      buttonAction: () => handlePlanAction('premium'),
    }
  ];

  const faqs = [
    {
      question: "What's included in the free plan?",
        answer: FREE_PLAN_FAQ_ANSWER
    },
    {
      question: "What does Pro include?",
      answer: "Pro includes 99 credits per month (an essay analysis costs 2 credits, a study pack or citation search costs 1), and unused credits roll over up to 499. It also includes 999,999 words for the Paper Summarizer, uploads up to 100MB per file, 100MB total library storage, all citation styles, full annotations and feedback, Apply WriteScholar revisions into your draft, and full access to quizzes, flashcards, crossword & Crater Blast."
    },
    {
      question: "How do credits work?",
      answer: `An essay analysis costs ${CREDIT_COSTS.analysis} credits. A study pack costs ${CREDIT_COSTS.studyPack} and a citation search costs ${CREDIT_COSTS.citation}. Essay outlines, paragraph starters, paragraph checks and sentence rewrites do not use credits; they have their own monthly allowance (2 outlines and 10 writing helps on Free, 100 and 500 on Pro, 250 and 1,000 on Premium). Free accounts get 4 credits a month, Pro gets 99 and Premium gets 199.`
    },
    {
      question: "Can I buy extra credits?",
      answer: `Yes. Any account, free or paid, can buy a top-up: ${TOPUP_PACKS.map((p) => `${p.credits} credits for $${p.price}`).join(' or ')}. It is a one-off payment, not a subscription. Top-up credits last ${TOPUP_MONTHS} months, are used after your plan's own credits, and do not count toward the 499 rollover cap. A plan costs less per credit, so top-ups suit a busy week rather than regular use.`
    },
    {
      question: "What does Premium add?",
      answer: "Premium includes everything in Pro with 199 credits per month (rolling over up to 499), 250 essay outlines and 1,000 writing helps a month, unlimited research-paper summarisation, and 1GB total library storage for your document library."
    },
    {
      question: "Can I change my plan after subscribing?",
      answer: "Yes, you can switch plans anytime. Upgrade or downgrade through your account settings. Plan changes take effect at your next billing cycle."
    },
    {
      question: "What payment methods do you accept?",
      answer: "We accept Visa and Mastercard payments processed securely through Stripe. All transactions are encrypted and secure."
    },
    {
      question: "What does the first month cost?",
      answer: "New subscribers pay half for the first month on a monthly plan: $9.99 for Pro and $19.99 for Premium. After that it is the standard price, $19.99 a month for Pro and $39.99 for Premium, until you cancel."
    },
    {
      question: "Is there a money-back guarantee?",
      answer: "Yes. We offer a 7-day money-back guarantee. If you're not satisfied, contact support within 7 days of your purchase for a full refund."
    },
    {
      question: "Do you offer team collaboration features?",
      answer: "No, our service is designed for individual use only. We do not offer team accounts, collaboration features, or multi-user access."
    },
    {
      question: "How does billing work?",
      answer: "Subscriptions are billed monthly or annually based on your chosen plan. Payment is processed automatically on your billing date through your selected payment method."
    }
  ];

  const getPrice = (plan: any) => {
    return billingCycle === 'yearly' ? plan.yearlyPrice : plan.monthlyPrice;
  };

  const getSavings = (plan: any) => {
    if (billingCycle === 'yearly' && plan.monthlyPrice > 0) {
      const monthlyTotal = plan.monthlyPrice * 12;
      const savings = monthlyTotal - plan.yearlyPrice;
      return Math.round((savings / monthlyTotal) * 100);
    }
    return 0;
  };

  const pricingContent = (
    <>
      {/* Hero + plans — same surface treatment as landing pricing section */}
      <section
        className="relative py-16 sm:py-24 overflow-hidden"
        aria-labelledby="pricing-page-heading"
      >
        <div className="absolute inset-0 bg-[#FAF7FF] dark:bg-stone-950" aria-hidden />

        {/* Mascot working on a laptop — top-right of the pricing hero. Tells
            users "this is what you'll be doing on Pro". Hidden on small screens. */}
        <img
          src="/mascot-laptop.webp"
          alt=""
          aria-hidden
          loading="lazy"
          decoding="async"
          className="hidden lg:block pointer-events-none absolute top-10 right-6 xl:right-12 w-44 xl:w-52 h-auto z-10"
        />

        <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-10 sm:mb-12">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#A560E8] dark:text-[#A560E8] mb-3">
              Pricing
            </p>
            <div className="mx-auto mb-4 h-1 w-12 rounded-full bg-[#A560E8]" aria-hidden />
            <h1
              id="pricing-page-heading"
              className="dash-serif text-[2rem] sm:text-[2.6rem] lg:text-[3rem] font-extrabold text-stone-900 dark:text-stone-50 mb-4 tracking-tight leading-[1.05]"
            >
              Stop losing marks you could have kept
            </h1>
            <p className="text-base sm:text-lg text-stone-600 dark:text-stone-400 leading-relaxed font-medium">
              {FREE_PLAN_SUMMARY_SHORT}. A free grade marks the first quarter of your essay. Pro opens your grade, every comment, the rewrites and one-click fixes: free for 7 days, then $19.99 a month.
            </p>
          </div>

          {/* Campaign offer confirmation — the winback email promised a
              specific price, so say plainly that the code is applied
              rather than leaving them to spot it at Stripe. */}
          {campaignPromo && (
            <div className="mx-auto mb-8 max-w-xl rounded-2xl border-2 border-[#A560E8] bg-[#F3EAFF] dark:bg-[#A560E8]/10 px-5 py-4 text-center">
              <p className="text-sm font-extrabold text-[#7733B5] dark:text-[#C9A0F0]">
                Your offer is applied
              </p>
              <p className="mt-1 text-[13px] font-semibold text-stone-600 dark:text-stone-300">
                Code{' '}
                <span className="font-extrabold tracking-wider text-[#7733B5] dark:text-[#C9A0F0]">
                  {campaignPromo}
                </span>{' '}
                is on your order — you&apos;ll see the discount at checkout, nothing to type in.
              </p>
            </div>
          )}

          <div className="flex flex-col items-center mb-10 sm:mb-12">
            <div className="inline-flex rounded-xl border-2 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-800 p-1">
              <button
                type="button"
                onClick={() => setBillingCycle('monthly')}
                className={`px-5 sm:px-6 py-2.5 rounded-[0.65rem] text-sm sm:text-base font-semibold transition-all ${
                  billingCycle === 'monthly'
                    ? 'bg-[#A560E8] text-white border-2 border-b-4 border-[#8A48C7] font-extrabold'
                    : 'text-stone-500 dark:text-stone-400 hover:text-stone-700 dark:hover:text-stone-200'
                }`}
              >
                Bill monthly
              </button>
              <button
                type="button"
                onClick={() => setBillingCycle('yearly')}
                className={`px-5 sm:px-6 py-2.5 rounded-[0.65rem] text-sm sm:text-base font-semibold transition-all flex items-center gap-2 ${
                  billingCycle === 'yearly'
                    ? 'bg-[#A560E8] text-white border-2 border-b-4 border-[#8A48C7] font-extrabold'
                    : 'text-stone-500 dark:text-stone-400 hover:text-stone-700 dark:hover:text-stone-200'
                }`}
              >
                Bill yearly
                <span
                  className={`px-2 py-0.5 text-[10px] sm:text-xs font-bold rounded-full ${
                    billingCycle === 'yearly'
                      ? 'bg-white/20 text-white'
                      : 'bg-[#F3EAFF] dark:bg-[#A560E8]/20 text-[#A560E8] dark:text-[#A560E8]'
                  }`}
                >
                  Save 17%
                </span>
              </button>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8 max-w-6xl mx-auto">
          {plans.map((plan) => (
            <div
              key={plan.id}
              className={`relative rounded-3xl p-6 sm:p-8 flex flex-col transition-all duration-200 bg-white dark:bg-stone-900 hover:-translate-y-1 ${
                plan.popular
                  ? 'border-2 border-b-4 border-[#A560E8] dark:border-[#A560E8] ring-2 ring-[#A560E8]/20 shadow-[0_26px_54px_-24px_rgba(165,96,232,0.5)]'
                  : plan.id === 'premium'
                  ? 'border-2 border-b-4 border-[#FFC800] dark:border-[#FFC800] bg-[#FFFAE5] dark:bg-stone-900 sm:col-span-2 lg:col-span-1 shadow-[0_18px_44px_-24px_rgba(255,200,0,0.40)]'
                  : 'border-2 border-b-4 border-stone-200 dark:border-stone-700 shadow-[0_12px_34px_-22px_rgba(0,0,0,0.16)]'
              }`}
            >
              {plan.popular && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                  <span className="bg-[#A560E8] text-white px-3 py-1 rounded-xl text-xs font-extrabold border-2 border-[#8A48C7]">
                    Most popular
                  </span>
                </div>
              )}
              {plan.id === 'premium' && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                  <span className="bg-[#FFC800] text-[#6B27A3] px-3 py-1 rounded-xl text-xs font-extrabold border-2 border-[#D4A300]">
                    2× credits
                  </span>
                </div>
              )}
              <div className={`text-center mb-6 ${plan.popular || plan.id === 'premium' ? 'pt-1' : ''}`}>
                <h3
                  className="text-xl font-extrabold mb-1 text-stone-900 dark:text-stone-100"
                >
                  {plan.name}
                </h3>
                <p className="mb-6 text-sm text-stone-500 dark:text-stone-400">{plan.description}</p>
                
                <div className="mb-4">
                  {plan.id !== 'free' && billingCycle === 'monthly' ? (
                    showSignupDiscount(newCustomer, 'monthly') ? (
                      /* New-customer monthly display — leads with the
                         NEWCUSTOMER first-month price (Pro $9.99,
                         Premium $19.99), anchored against the standard
                         monthly price, with the renewal price spelled
                         out underneath. The coupon is auto-applied at
                         checkout so this is exactly what Stripe charges. */
                      <div className="flex flex-col items-center gap-1">
                        <span className="text-2xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2">
                          ${plan.monthlyPrice.toFixed(2)}
                        </span>
                        <span className="text-4xl font-bold text-stone-800 dark:text-stone-100">
                          ${(plan.id === 'pro' && flashOffer.active && !campaignPromo
                            ? FLASH_FIRST_MONTH_PRICE
                            : FIRST_MONTH_PRICE[plan.id] ?? plan.monthlyPrice
                          ).toFixed(2)}
                        </span>
                        <span className="text-stone-500 dark:text-stone-400 text-sm">
                          first month, then ${plan.monthlyPrice.toFixed(2)}/mo
                        </span>
                        {plan.id === 'pro' && flashOffer.active && !campaignPromo ? (
                          <span className="inline-flex items-center rounded-lg bg-[#FF4B4B] px-2 py-0.5 font-mono text-xs font-extrabold tabular-nums text-white">
                            First-day price ends in {flashOffer.hours}:{flashOffer.minutes}:{flashOffer.seconds}
                          </span>
                        ) : (
                          <span className="text-[#46A302] text-xs font-extrabold">
                            NEWCUSTOMER discount applied at checkout
                          </span>
                        )}
                      </div>
                    ) : LAUNCH_OFFER_ENABLED && (plan.id === 'pro' || plan.id === 'premium') ? (
                      /* Student launch price against the list price it moves to after launch. */
                      <div className="flex flex-col items-center gap-1">
                        <span className="text-2xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2 decoration-[#FF4B4B]">
                          ${LIST_MONTHLY_PRICE[plan.id].toFixed(2)}
                        </span>
                        <span className="text-4xl font-bold text-stone-800 dark:text-stone-100">
                          ${plan.monthlyPrice.toFixed(2)}
                          <span className="ml-1 text-base font-bold text-stone-500 dark:text-stone-400">/mo</span>
                        </span>
                        <span className="inline-flex items-center rounded-lg bg-[#FFC800] px-2 py-0.5 text-xs font-extrabold text-[#5A4500] border-2 border-[#D4A300]">
                          {LAUNCH_OFFER_LABEL} · save ${launchSaving(plan.id as 'pro' | 'premium')}/mo
                        </span>
                        <span className="text-stone-500 dark:text-stone-400 text-xs">
                          {LAUNCH_OFFER_FOOTNOTE}
                        </span>
                      </div>
                    ) : newCustomer && TRIAL_DAYS > 0 && (plan.id === 'pro' || plan.id === 'premium') ? (
                      /* Free trial for new customers: $0 today, the plan price after. */
                      <div className="flex flex-col items-center gap-1">
                        <span className="text-4xl font-bold text-stone-800 dark:text-stone-100">
                          {TRIAL_PRICE > 0 ? `$${TRIAL_PRICE}` : 'Free'}
                          <span className="ml-1 text-base font-bold text-stone-500 dark:text-stone-400">for {TRIAL_DAYS} days</span>
                        </span>
                        <span className="text-stone-500 dark:text-stone-400 text-sm">
                          then ${plan.monthlyPrice.toFixed(2)}/mo · card needed, $0 today
                        </span>
                        <span className="text-[#46A302] text-xs font-extrabold">
                          {TRIAL_CREDITS} credits, everything unlocked · cancel anytime
                        </span>
                      </div>
                    ) : (
                      /* Returning customers see the plain standard price. */
                      <div className="flex flex-col items-center gap-1">
                        <span className="text-4xl font-bold text-stone-800 dark:text-stone-100">
                          ${plan.monthlyPrice.toFixed(2)}
                        </span>
                        <span className="text-stone-500 dark:text-stone-400 text-sm">
                          /month
                        </span>
                      </div>
                    )
                  ) : plan.id !== 'free' && billingCycle === 'yearly' ? (
                    /* Yearly price display:
                       • Struck-through "was" price = yearlyPrice + $100
                         (Pro: $299.99 → $199.99 ; Premium: $499.99 → $399.99).
                       • Active price = the real plan.yearlyPrice from
                         the plans data. */
                    <div className="flex flex-col items-center gap-1">
                      <span className="text-2xl font-semibold text-stone-400 dark:text-stone-500 line-through decoration-2">
                        ${(plan.yearlyPrice + 100).toFixed(2)}
                      </span>
                      <span className="text-4xl font-bold text-stone-800 dark:text-stone-100">
                        ${plan.yearlyPrice.toFixed(2)}
                      </span>
                      <span className="text-stone-500 dark:text-stone-400 text-sm">
                        /year
                      </span>
                    </div>
                  ) : (
                    <>
                      <span className="text-4xl font-bold text-stone-800 dark:text-stone-100">
                        ${getPrice(plan)}
                      </span>
                      <span className="text-stone-500 dark:text-stone-400 ml-2">
                        /{billingCycle === 'yearly' ? 'year' : 'month'}
                      </span>
                    </>
                  )}
                </div>

                {getSavings(plan) > 0 && (
                  <div className="text-[#A560E8] text-sm font-extrabold mb-4">
                    Save {getSavings(plan)}% with yearly billing
                  </div>
                )}
              </div>

              <div className="mb-8">
                <ul className="space-y-2.5">
                  {plan.features.map((feature, index) => (
                    <li key={index} className="flex items-start gap-2 text-sm sm:text-[0.9375rem]">
                      <svg
                        className={`w-5 h-5 flex-shrink-0 mt-0.5 ${
                          plan.id === 'premium'
                            ? 'text-[#D4A300]'
                            : 'text-[#A560E8]'
                        }`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        aria-hidden
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      <span className="text-stone-600 dark:text-stone-400">{feature}</span>
                    </li>
                  ))}
                </ul>
                {plan.limitations?.length > 0 && (
                  <ul className="space-y-2 mt-4 pt-4 border-t border-stone-200 dark:border-stone-600">
                    {plan.limitations.map((lim, i) => (
                      <li key={i} className="flex items-start text-sm text-stone-500 dark:text-stone-500">
                        <span className="mr-2">•</span>
                        <span>{lim}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <button
                type="button"
                onClick={isCurrentPlanId(plan.id) ? undefined : () => plan.buttonAction()}
                disabled={isCurrentPlanId(plan.id) || processingPlan !== null}
                className={`w-full py-3 px-6 rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                  isCurrentPlanId(plan.id)
                    ? 'bg-stone-100 dark:bg-stone-800 text-stone-400 border-2 border-stone-200 dark:border-stone-700 cursor-not-allowed font-extrabold'
                    : plan.popular
                      ? 'bg-[#A560E8] hover:bg-[#8A48C7] text-white font-extrabold uppercase tracking-wide border-2 border-b-4 border-[#8A48C7] active:border-b-2 active:translate-y-0.5'
                      : plan.id === 'premium'
                        ? 'bg-[#FFC800] hover:bg-[#FFD52E] text-[#6B27A3] font-extrabold uppercase tracking-wide border-2 border-b-4 border-[#D4A300] active:border-b-2 active:translate-y-0.5'
                        : 'bg-stone-100 dark:bg-stone-800 hover:bg-stone-200 dark:hover:bg-stone-700 text-stone-900 dark:text-stone-100 border-2 border-b-4 border-stone-200 dark:border-stone-600 font-extrabold active:border-b-2 active:translate-y-0.5'
                }`}
              >
                {isCurrentPlanId(plan.id) ? (
                  'Current Plan'
                ) : processingPlan === plan.id ? (
                  <span className="flex items-center justify-center gap-2">
                    <div className="animate-spin rounded-full h-5 w-5 border-2 border-current border-t-transparent" aria-hidden="true" />
                    Redirecting…
                  </span>
                ) : (
                  plan.buttonText
                )}
              </button>

              {/* Social proof — only on the popular plan, right under its CTA. */}
              {plan.popular && (
                <p className="mt-3 flex items-center justify-center gap-1.5 text-[12px] font-bold text-stone-500 dark:text-stone-400">
                  <span className="text-[#FFC800] tracking-tight" aria-hidden>★★★★★</span>
                  Join <span className="text-stone-700 dark:text-stone-200 font-extrabold tabular-nums">50,000+</span> students on Pro
                </p>
              )}
            </div>
          ))}
          </div>
        </div>
      </section>

      {/* Credit top-ups: a one-off purchase for any account */}
      <section className="relative px-4 pb-4 sm:px-6" aria-labelledby="pricing-topup-heading" style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}>
        <div className="mx-auto flex w-full max-w-[1040px] flex-wrap items-center gap-6 rounded-[28px] border border-[#E4D4F8] bg-white p-6 shadow-[0_2px_4px_rgba(60,40,90,0.04),0_22px_50px_-34px_rgba(90,45,140,0.55)] dark:border-stone-700 dark:bg-stone-900 sm:p-8">
          <div className="flex min-w-0 flex-[1_1_320px] items-center gap-4">
            <img src="/icons/credits.webp" alt="" width={72} height={72} className="h-[72px] w-[72px] shrink-0 object-contain" />
            <div className="min-w-0">
              <h2 id="pricing-topup-heading" className="m-0 text-[24px] font-black leading-tight tracking-[-0.01em] text-stone-900 dark:text-stone-50">Need a few more credits?</h2>
              <p className="m-0 mt-1.5 text-[15px] font-bold leading-snug text-stone-600 dark:text-stone-300">
                Buy a top-up on any plan, including Free. One-off payment. Top-up credits last {TOPUP_MONTHS} months and are used after your plan&apos;s own.
              </p>
            </div>
          </div>
          <div className="flex flex-[1_1_300px] flex-wrap gap-3">
            {TOPUP_PACKS.map((pack) => (
              <button
                key={pack.id}
                type="button"
                disabled={!!topUpBusy}
                onClick={() => void handleTopUp(pack.id)}
                className="flex min-h-[84px] flex-[1_1_130px] flex-col items-center justify-center rounded-2xl border-2 border-b-4 border-[#F0C94A] bg-[#FFF8DD] px-3 py-2 text-stone-900 transition-transform hover:-translate-y-0.5 active:translate-y-0.5 active:border-b-2 disabled:opacity-60 dark:border-[#6B5A1C] dark:bg-[#2E2814] dark:text-stone-50"
              >
                <span className="text-[19px] font-black">{topUpBusy === pack.id ? 'Opening…' : `${pack.credits} credits`}</span>
                <span className="text-[15px] font-extrabold text-stone-600 dark:text-stone-300">${pack.price}</span>
              </button>
            ))}
            {topUpError && <p role="alert" className="m-0 w-full text-[14px] font-extrabold text-[#9A3412]">{topUpError}</p>}
          </div>
        </div>
      </section>

      {/* FAQ — landing FAQ / editorial theme */}
      <section
        className="relative py-16 sm:py-24 overflow-hidden"
        aria-labelledby="pricing-faq-heading"
      >
        <div className="absolute inset-0 bg-white dark:bg-stone-950" aria-hidden />

        <div className="relative z-10 max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center max-w-2xl mx-auto mb-10 sm:mb-12">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#A560E8] dark:text-[#A560E8] mb-3">
              FAQ
            </p>
            <div className="mx-auto mb-4 h-1 w-12 rounded-full bg-[#A560E8]" aria-hidden />
            <h2
              id="pricing-faq-heading"
              className="text-2xl sm:text-3xl lg:text-[2.35rem] font-extrabold text-stone-900 dark:text-stone-100 mb-4 tracking-tight leading-tight"
            >
              Frequently Asked Questions
            </h2>
            <p className="text-base sm:text-lg text-stone-600 dark:text-stone-400 leading-relaxed">
              Billing, plans, and what&apos;s included.
            </p>
          </div>

          <div className="rounded-3xl border-2 border-b-4 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 shadow-[0_12px_34px_-22px_rgba(0,0,0,0.16)] p-6 sm:p-8">
            <div className="grid md:grid-cols-2 gap-6 sm:gap-8">
              {faqs.map((faq, index) => (
                <div key={index} className="space-y-2">
                  <h3 className="font-semibold text-stone-900 dark:text-stone-100 text-sm leading-snug">{faq.question}</h3>
                  <p className="text-stone-600 dark:text-stone-400 text-sm leading-relaxed">{faq.answer}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* CTA — same glass card feel as landing “Get started” */}
      <section className="relative py-16 sm:py-24 overflow-hidden">
        <div className="absolute inset-0 bg-[#FAF7FF] dark:bg-stone-950" aria-hidden />

        <div className="relative z-10 max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center rounded-3xl border-2 border-b-4 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 shadow-[0_12px_34px_-22px_rgba(0,0,0,0.16)] px-6 py-10 sm:px-10 sm:py-12">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#A560E8] dark:text-[#A560E8] mb-3">
              Get started
            </p>
            <div className="mx-auto mb-5 h-1 w-12 rounded-full bg-[#A560E8]" aria-hidden />
            <h2
              className="text-2xl sm:text-3xl lg:text-[2.35rem] font-extrabold text-stone-900 dark:text-stone-50 mb-4 tracking-tight leading-[1.15]"
            >
              {user ? 'Your next assignment is waiting' : 'Ready to hand in your best work yet?'}
            </h2>
            <p className="text-base sm:text-lg text-stone-600 dark:text-stone-400 mb-8 max-w-xl mx-auto leading-relaxed">
              {user
                ? 'Drop it into your dashboard and see exactly what to fix before it’s due.'
                : `${FREE_CREDITS} free credits a month, no card. Pro is $9.99 for your first month, then $19.99. Cancel anytime.`}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 justify-center items-stretch sm:items-center">
              {user ? (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate('dashboard')}
                    className="inline-flex items-center justify-center gap-2 px-8 py-3.5 bg-[#A560E8] hover:bg-[#4CAF00] text-white font-extrabold uppercase tracking-wide rounded-xl border-2 border-b-4 border-[#8A48C7] active:border-b-2 active:translate-y-0.5 transition-all duration-150 text-base"
                  >
                    Go to dashboard
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('contact')}
                    className="inline-flex items-center justify-center px-7 py-3.5 bg-white dark:bg-stone-800 text-stone-700 dark:text-stone-200 font-extrabold uppercase tracking-wide rounded-xl border-2 border-b-4 border-stone-200 dark:border-stone-600 active:border-b-2 active:translate-y-0.5 hover:bg-stone-50 dark:hover:bg-stone-700 transition-all duration-150 text-base"
                  >
                    Contact support
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigate('signup')}
                    className="inline-flex items-center justify-center gap-2 px-8 py-3.5 bg-[#A560E8] hover:bg-[#4CAF00] text-white font-extrabold uppercase tracking-wide rounded-xl border-2 border-b-4 border-[#8A48C7] active:border-b-2 active:translate-y-0.5 transition-all duration-150 text-base"
                  >
                    Sign up free
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden>
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('contact')}
                    className="inline-flex items-center justify-center px-7 py-3.5 bg-white dark:bg-stone-800 text-stone-700 dark:text-stone-200 font-extrabold uppercase tracking-wide rounded-xl border-2 border-b-4 border-stone-200 dark:border-stone-600 active:border-b-2 active:translate-y-0.5 hover:bg-stone-50 dark:hover:bg-stone-700 transition-all duration-150 text-base"
                  >
                    Contact us
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      <Footer onNavigate={onNavigate} />
    </>
  );

  if (user) {
    return (
      <div className="bg-[#FAF7FF] dark:bg-stone-950" style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}>
        {pricingContent}
      </div>
    );
  }

  return (
    <div className="relative min-h-screen overflow-x-clip bg-[#FAF7FF] dark:bg-stone-950" style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}>
      <WriteScholarEditorialBackgroundLayers position="fixed" />
      <Header onNavigate={onNavigate} user={user} onLogout={onLogout} currentPage="pricing" />
      {pricingContent}
    </div>
  );
};

export default PricingPage;
