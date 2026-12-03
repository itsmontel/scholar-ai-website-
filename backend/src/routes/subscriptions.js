const express = require('express');
const router = express.Router();
const subscriptionService = require('../services/subscriptionService');
const { authenticateToken } = require('../middleware/auth');
const { getSupabase } = require('../database/connection');

/** Raw Stripe/service errors are for server logs only; omit from JSON in production. */
function devOnlyErrorDetail(detail) {
  if (process.env.NODE_ENV !== 'development') return undefined;
  if (detail == null) return undefined;
  return typeof detail === 'string' ? detail : String(detail);
}

const CHECKOUT_GENERIC =
  'We could not start checkout. Please refresh the page and try again.';

// @route   POST /api/subscriptions/create-checkout-session
// @desc    Create a Stripe checkout session for subscription
// @access  Private
router.post('/create-checkout-session', authenticateToken, async (req, res) => {
  try {
    const { planType, billingCycle, successUrl, cancelUrl, promoCode, trialPeriodDays, embedded, returnUrl } =
      req.body;
    const userId = req.user.id;
    const isEmbedded = embedded === true;

    // Off by default: a card is stronger proof of a real person than an
    // email link, and an inbox detour at the moment of paying loses sales.
    // Free-grade abuse is handled by unverifiedGradeGuard, not here.
    // Set REQUIRE_VERIFIED_EMAIL_FOR_CHECKOUT=true on Railway to turn it on.
    if (process.env.REQUIRE_VERIFIED_EMAIL_FOR_CHECKOUT === 'true' && req.user.email_verified !== true) {
      const { verifyEmailResponse } = require('../services/unverifiedGradeGuard');
      const body = verifyEmailResponse(req.user, 'checkout');
      body.message = `Verify your email before upgrading. We sent a link to ${req.user.email}.`;
      return res.status(403).json(body);
    }

    if (!planType || !billingCycle) {
      return res.status(400).json({
        success: false,
        message: CHECKOUT_GENERIC
      });
    }

    if (!isEmbedded && (!successUrl || !cancelUrl)) {
      return res.status(400).json({
        success: false,
        message: CHECKOUT_GENERIC
      });
    }

    if (isEmbedded) {
      const ru =
        typeof returnUrl === 'string' && returnUrl.includes('{CHECKOUT_SESSION_ID}')
          ? returnUrl.trim()
          : `${process.env.FRONTEND_URL || 'http://localhost:5173'}/onboarding?session_id={CHECKOUT_SESSION_ID}`;
      if (!ru.includes('{CHECKOUT_SESSION_ID}')) {
        return res.status(400).json({
          success: false,
          message: CHECKOUT_GENERIC
        });
      }
    }

    if (planType !== 'pro' && planType !== 'premium') {
      return res.status(400).json({
        success: false,
        message: 'That subscription option is not available.'
      });
    }

    // Get user details from the authenticated user (already available from auth middleware)
    const user = req.user;
    let customerId = user.stripe_customer_id;

    // Create Stripe customer if doesn't exist
    if (!customerId) {
      const customerResult = await subscriptionService.createStripeCustomer(
        user.email,
        user.name || user.email
      );

      if (!customerResult.success) {
        console.error('create-checkout-session: createStripeCustomer failed:', customerResult.error);
        return res.status(500).json({
          success: false,
          message: 'We could not start checkout. Please try again in a moment.',
          error: devOnlyErrorDetail(customerResult.error)
        });
      }

      customerId = customerResult.customerId;

      // Update user with Stripe customer ID (service role required - anon blocked by RLS)
      const { error: updateError } = await getSupabase()
        .from('users')
        .update({ stripe_customer_id: customerId })
        .eq('id', user.id);

      if (updateError) {
        console.error('Error updating user with Stripe customer ID:', updateError);
      }
    }

    let effectivePromoCode = typeof promoCode === 'string' && promoCode.trim() ? promoCode.trim() : null;
    const WELCOME_PROMO_CODES = ['NEWCUSTOMER', 'MAY2026'];

    // The $1 trial (7 days, 5 credits) is the front-door offer. One per
    // email, and never for an account that has subscribed before. The $1
    // is a one-off line item (createCheckoutSession); the plan then bills
    // at full price when the trial ends.
    // creditService.TRIAL_DAYS is 0 since the free first grade replaced
    // the trial (2026-11-01), so any trialPeriodDays an older client still
    // sends is ignored and checkout is the plain subscription.
    const trialsEnabled = require('../services/creditService').TRIAL_DAYS > 0;
    let trialDays =
      trialsEnabled &&
      trialPeriodDays != null &&
      Number.isFinite(Number(trialPeriodDays)) &&
      Number(trialPeriodDays) > 0
        ? Number(trialPeriodDays)
        : 0;
    if (trialDays > 0) {
      try {
        const trialEligibility = await subscriptionService.checkTrialEligibility(user.email);
        const everSubscribed = await subscriptionService.hasEverSubscribed(userId);
        if (!trialEligibility.eligible || everSubscribed) trialDays = 0;
      } catch (trialCheckError) {
        console.error('create-checkout-session: trial eligibility check failed:', trialCheckError);
        trialDays = 0;
      }
    }
    // The $1 trial carries no discount code of any kind.
    if (trialDays > 0) effectivePromoCode = null;

    // NEWCUSTOMER (legacy alias: MAY2026) is the auto-applied welcome
    // discount for first-time customers. The frontend decides whether to
    // show the discounted price optimistically; this is the authoritative
    // check — anyone who has ever trialed or subscribed (even pre-tracking
    // legacy accounts) gets the code silently stripped so churned users
    // can't re-subscribe at the new-customer price.
    // The offer has ended: nobody gets the welcome code after WELCOME_PROMO_ENDS_AT.
    if (effectivePromoCode && WELCOME_PROMO_CODES.includes(effectivePromoCode.toUpperCase()) && !require('../config/welcomePromo').welcomePromoLive()) {
      effectivePromoCode = null;
    }
    if (effectivePromoCode && WELCOME_PROMO_CODES.includes(effectivePromoCode.toUpperCase())) {
      try {
        const trialEligibility = await subscriptionService.checkTrialEligibility(user.email);
        const everSubscribed = await subscriptionService.hasEverSubscribed(userId);
        if (!trialEligibility.eligible || everSubscribed) {
          console.log(
            `create-checkout-session: stripping welcome promo ${effectivePromoCode} for user ${userId} (not a new customer)`
          );
          effectivePromoCode = null;
        }
      } catch (eligibilityError) {
        // Fail closed: if we can't verify eligibility, don't apply the discount.
        console.error('create-checkout-session: welcome promo eligibility check failed:', eligibilityError);
        effectivePromoCode = null;
      }
    }

    // First-day flash offer upgrades the welcome discount for Pro monthly.
    // The welcome code stays as the fallback in case the coupon is missing.
    let flashCouponId = null;
    const welcomeOrNone =
      !effectivePromoCode || WELCOME_PROMO_CODES.includes(effectivePromoCode.toUpperCase());
    if (trialDays === 0 && planType === 'pro' && billingCycle === 'monthly' && welcomeOrNone) {
      const flashEndsAt = await subscriptionService.getFlashOfferEndsAt(user);
      if (flashEndsAt) {
        flashCouponId = subscriptionService.FLASH_COUPON_ID;
        if (!effectivePromoCode) effectivePromoCode = 'NEWCUSTOMER';
      }
    }

    // Optional promoCode in body applies that code when provided.
    const embeddedReturnUrl =
      typeof returnUrl === 'string' && returnUrl.includes('{CHECKOUT_SESSION_ID}')
        ? returnUrl.trim()
        : undefined;

    const sessionResult = await subscriptionService.createCheckoutSession(
      customerId,
      planType,
      billingCycle,
      userId,
      effectivePromoCode,
      user.email,
      successUrl,
      cancelUrl,
      {
        trialPeriodDays: trialDays,
        embedded: isEmbedded,
        ...(flashCouponId ? { couponId: flashCouponId } : {}),
        ...(embeddedReturnUrl ? { returnUrl: embeddedReturnUrl } : {})
      }
    );

    if (!sessionResult.success) {
      console.error('create-checkout-session: Stripe session failed:', sessionResult.error);
      return res.status(500).json({
        success: false,
        message: 'We could not start checkout. Please try again in a moment.',
        error: devOnlyErrorDetail(sessionResult.error)
      });
    }

    // Funnel: one row per checkout opened, whichever page opened it.
    require('./events').recordServerEvent('checkout_session_created', userId, { plan: planType, cycle: billingCycle });
    res.json({
      success: true,
      data: {
        sessionId: sessionResult.sessionId,
        checkoutUrl: sessionResult.url,
        ...(isEmbedded && sessionResult.clientSecret
          ? { clientSecret: sessionResult.clientSecret }
          : {})
      }
    });

  } catch (error) {
    console.error('Error creating checkout session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create checkout session',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   POST /api/subscriptions/sync-checkout-session
// @desc    Confirm Embedded Checkout session and sync subscription to DB (webhook may lag)
// @access  Private
// Buy a credit top-up: starts a one-off Stripe Checkout and returns its URL.
router.post('/topup-checkout', authenticateToken, async (req, res) => {
  try {
    const creditService = require('../services/creditService');
    const { pack, successUrl, cancelUrl } = req.body || {};
    if (!creditService.TOPUP_PACKS[pack]) {
      return res.status(400).json({ success: false, message: 'Choose a credit pack first.' });
    }
    const user = req.user;
    let customerId = user.stripe_customer_id;
    if (!customerId) {
      const customerResult = await subscriptionService.createStripeCustomer(user.email, user.name || user.email);
      if (!customerResult.success) {
        return res.status(500).json({ success: false, message: 'We could not start checkout. Please try again in a moment.' });
      }
      customerId = customerResult.customerId;
      const { error: updateError } = await getSupabase().from('users').update({ stripe_customer_id: customerId }).eq('id', user.id);
      if (updateError) console.error('topup-checkout: could not save Stripe customer id:', updateError);
    }
    // Only send the buyer back to this site: the configured front end, or the
    // origin the request came from when that is one the API already allows.
    const allowedOrigins = [process.env.FRONTEND_URL, 'https://writescholar.com', 'https://www.writescholar.com', 'http://localhost:5173']
      .filter(Boolean)
      .map((u) => { try { return new URL(u).origin; } catch { return null; } })
      .filter(Boolean);
    const ok = (u) => {
      try { return typeof u === 'string' && allowedOrigins.includes(new URL(u.replace('{CHECKOUT_SESSION_ID}', 'x')).origin); } catch { return false; }
    };
    const result = await subscriptionService.createTopUpCheckoutSession(customerId, user.id, pack, ok(successUrl) ? successUrl : null, ok(cancelUrl) ? cancelUrl : null);
    if (!result.success) {
      return res.status(500).json({ success: false, message: 'We could not start checkout. Please try again in a moment.' });
    }
    res.json({ success: true, data: { url: result.url, sessionId: result.sessionId } });
  } catch (error) {
    console.error('topup-checkout error:', error);
    res.status(500).json({ success: false, message: 'We could not start checkout. Please try again in a moment.' });
  }
});

// Back from Stripe after a top-up: add the credits now rather than waiting for the webhook.
router.post('/topup-confirm', authenticateToken, async (req, res) => {
  try {
    const creditService = require('../services/creditService');
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    if (!sessionId) return res.status(400).json({ success: false, message: 'Missing session.' });
    const found = await subscriptionService.retrieveCheckoutSession(sessionId);
    const session = found.success ? found.session : null;
    if (!session || session.metadata?.kind !== 'credit_topup' || session.metadata?.user_id !== String(req.user.id)) {
      return res.status(404).json({ success: false, message: 'We could not find that purchase.' });
    }
    if (session.payment_status !== 'paid') {
      return res.json({ success: true, data: { paid: false } });
    }
    const result = await creditService.grantTopUp(req.user.id, session.metadata.pack, session.id);
    res.json({ success: true, data: { paid: true, credits: result.credits } });
  } catch (error) {
    console.error('topup-confirm error:', error);
    res.status(500).json({ success: false, message: 'We could not confirm that purchase yet. Your credits will appear shortly.' });
  }
});

router.post('/sync-checkout-session', authenticateToken, async (req, res) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (!sessionId) {
      return res.status(400).json({
        success: false,
        message: 'We could not confirm your subscription yet. Please try again.'
      });
    }

    const result = await subscriptionService.syncCheckoutSessionForUser(sessionId, req.user.id);
    if (!result.success) {
      console.warn('sync-checkout-session failed:', result.error);
      return res.status(400).json({
        success: false,
        message: 'We could not confirm your subscription yet. Please try again.'
      });
    }

    res.json({
      success: true,
      data: {
        plan: result.plan,
        subscriptionStatus: result.subscriptionStatus
      }
    });
  } catch (error) {
    console.error('Error syncing checkout session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to sync checkout session'
    });
  }
});

// @route   POST /api/subscriptions/decline-trial
// @desc    User forfeits the one-time 7-day free trial (e.g. after canceling Stripe from tutorial paywall)
// @access  Private
router.post('/decline-trial', authenticateToken, async (req, res) => {
  try {
    const email = req.user.email;
    if (!email) {
      return res.status(400).json({ success: false, message: 'User email not found' });
    }
    const result = await subscriptionService.recordTrialDecline(email);
    if (!result.success) {
      return res.status(500).json({
        success: false,
        message: result.error || 'Failed to record trial decline'
      });
    }
    res.json({ success: true });
  } catch (error) {
    console.error('Error declining trial:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to decline trial'
    });
  }
});

// @route   GET /api/subscriptions/current
// @desc    Get user's current subscription
// @access  Private
router.get('/current', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);

    // If user has a paid plan, get details from Stripe
    let stripeSubscription = null;
    if (subscriptionDetails.plan !== 'free' && subscriptionDetails.stripeCustomerId) {
      // Get the most recent live subscription (active, trialing, or past_due).
      // Trialing users were previously excluded by the strict status='active' filter.
      const { data: subscription, error } = await getSupabase()
        .from('subscriptions')
        .select('stripe_subscription_id, status, current_period_start, current_period_end')
        .eq('user_id', userId)
        .in('status', ['active', 'trialing', 'past_due'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!error && subscription) {
        const stripeResult = await subscriptionService.getStripeSubscription(subscription.stripe_subscription_id);
        if (stripeResult.success) {
          stripeSubscription = stripeResult.subscription;
        }
      }
    }

    res.json({
      success: true,
      plan: subscriptionDetails.plan,
      stripeSubscription,
      planLimits: subscriptionService.PLAN_LIMITS[subscriptionService.normalizePlanForLimits(subscriptionDetails.plan)] || subscriptionService.PLAN_LIMITS.free
    });

  } catch (error) {
    console.error('Error fetching current subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch subscription details',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   PUT /api/subscriptions/update
// @desc    Update user's subscription plan
// @access  Private
router.put('/update', authenticateToken, async (req, res) => {
  try {
    const { newPlan } = req.body;
    const userId = req.user.id;

    if (newPlan !== 'pro' && newPlan !== 'premium') {
      return res.status(400).json({
        success: false,
        message: 'Invalid plan. Must be pro or premium.'
      });
    }

    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);

    if (subscriptionDetails.plan === 'free') {
      return res.status(400).json({
        success: false,
        message: 'Cannot update free plan. Please use checkout to upgrade.'
      });
    }

    // Get the user's current Stripe subscription. Includes `trialing` and
    // `past_due` so users in trial or in payment-retry can also switch plans.
    const { data: subscription, error: subError } = await getSupabase()
      .from('subscriptions')
      .select('stripe_subscription_id')
      .eq('user_id', userId)
      .in('status', ['active', 'trialing', 'past_due'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subError || !subscription) {
      return res.status(404).json({
        success: false,
        message: 'No active subscription found'
      });
    }

    // Get current subscription details from Stripe to determine billing cycle
    const stripeSubscription = await subscriptionService.getStripeSubscription(subscription.stripe_subscription_id);
    if (!stripeSubscription.success) {
      return res.status(500).json({
        success: false,
        message: 'Failed to retrieve current subscription details'
      });
    }

    // Determine current billing cycle based on Stripe subscription
    const currentPriceId = stripeSubscription.subscription.items.data[0].price.id;
    const isMonthly = currentPriceId.includes('monthly') || currentPriceId === process.env.STRIPE_STARTER_MONTHLY_PRICE_ID || currentPriceId === process.env.STRIPE_PREMIUM_MONTHLY_PRICE_ID;
    const billingCycle = isMonthly ? 'monthly' : 'yearly';

    const newPriceId = subscriptionService.getPriceId(newPlan, billingCycle);
    if (!newPriceId) {
      return res.status(400).json({
        success: false,
        message: 'Invalid plan configuration'
      });
    }

    // Update subscription in Stripe
    const updateResult = await subscriptionService.updateStripeSubscription(
      subscription.stripe_subscription_id,
      newPriceId
    );

    if (!updateResult.success) {
      console.error('update subscription: Stripe failed:', updateResult.error);
      return res.status(500).json({
        success: false,
        message: 'Failed to update subscription',
        error: devOnlyErrorDetail(updateResult.error)
      });
    }

    // Update user's plan in database (service role required - RLS on users).
    // Webhook will also fire `subscription.updated` and converge on the same
    // value via resolveEffectivePlan(); this immediate write just gives the UI
    // faster feedback.
    const { error: updateError } = await getSupabase()
      .from('users')
      .update({ subscription_plan: newPlan })
      .eq('id', userId);

    if (updateError) {
      console.error('Error updating user plan:', updateError);
      return res.status(500).json({
        success: false,
        message: 'Failed to update user plan'
      });
    }

    res.json({
      success: true,
      message: 'Subscription updated successfully',
      newPlan,
      planLimits: subscriptionService.PLAN_LIMITS[subscriptionService.normalizePlanForLimits(newPlan)] || subscriptionService.PLAN_LIMITS.free
    });

  } catch (error) {
    console.error('Error updating subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to update subscription',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   POST /api/subscriptions/cancel
// @desc    Cancel user's subscription
// @access  Private
router.post('/cancel', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);

    if (subscriptionDetails.plan === 'free') {
      return res.status(400).json({
        success: false,
        message: 'No active subscription to cancel'
      });
    }

    // Get the user's current Stripe subscription. Includes `trialing` and
    // `past_due` so users in trial or in payment-retry can also cancel.
    const { data: subscription, error: subError } = await getSupabase()
      .from('subscriptions')
      .select('stripe_subscription_id')
      .eq('user_id', userId)
      .in('status', ['active', 'trialing', 'past_due'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subError || !subscription) {
      return res.status(404).json({
        success: false,
        message: 'No active subscription found'
      });
    }

    // Schedule cancellation at the end of the current billing period.
    // The user keeps paid access until current_period_end. The actual downgrade
    // to 'free' is performed by the `customer.subscription.deleted` webhook
    // when Stripe finalizes the cancellation.
    const cancelResult = await subscriptionService.cancelStripeSubscription(
      subscription.stripe_subscription_id
    );

    if (!cancelResult.success) {
      console.error('cancel subscription: Stripe failed:', cancelResult.error);
      return res.status(500).json({
        success: false,
        message: 'Failed to cancel subscription',
        error: devOnlyErrorDetail(cancelResult.error)
      });
    }

    const stripeSub = cancelResult.subscription;
    const periodEnd = stripeSub?.current_period_end
      ? new Date(stripeSub.current_period_end * 1000)
      : null;

    // Mark the subscription row as scheduled-to-cancel. Status stays as-is
    // (active/trialing) because the user still has access. The webhook will
    // flip status to 'canceled' and clear the user's plan when the period ends.
    const { error: updateError } = await getSupabase()
      .from('subscriptions')
      .update({
        cancel_at_period_end: true,
        current_period_end: periodEnd ? periodEnd.toISOString() : undefined,
      })
      .eq('user_id', userId)
      .eq('stripe_subscription_id', subscription.stripe_subscription_id);

    if (updateError) {
      console.error('Error marking subscription as cancel-at-period-end:', updateError);
    }

    res.json({
      success: true,
      message: 'Subscription will cancel at the end of the current billing period',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: periodEnd ? periodEnd.toISOString() : null,
      currentPlan: subscriptionDetails.plan,
    });

  } catch (error) {
    console.error('Error canceling subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to cancel subscription',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   POST /api/subscriptions/pause
// @desc    Pause the user's subscription for N days (cancellation
//          retention flow — "Need a break? Pause for 30 days"). Uses
//          Stripe's pause_collection so no charges fire during the
//          pause window; user keeps Pro features for the duration.
// @access  Private
router.post('/pause', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const rawDays = Number(req.body?.days);
    const days =
      Number.isFinite(rawDays) && rawDays > 0 && rawDays <= 90
        ? Math.floor(rawDays)
        : 30;

    const { data: subscription, error: subError } = await getSupabase()
      .from('subscriptions')
      .select('stripe_subscription_id')
      .eq('user_id', userId)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subError || !subscription) {
      return res.status(404).json({
        success: false,
        message: 'No active subscription to pause',
      });
    }

    const pauseResult = await subscriptionService.pauseStripeSubscription(
      subscription.stripe_subscription_id,
      days,
    );

    if (!pauseResult.success) {
      console.error('pause subscription: Stripe failed:', pauseResult.error);
      return res.status(500).json({
        success: false,
        message: 'We could not pause your subscription. Please try again.',
        error: devOnlyErrorDetail(pauseResult.error),
      });
    }

    res.json({
      success: true,
      message: `Subscription paused for ${days} days`,
      resumesAt: pauseResult.resumesAt
        ? new Date(pauseResult.resumesAt * 1000).toISOString()
        : null,
      days,
    });
  } catch (error) {
    console.error('Error pausing subscription:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to pause subscription',
      error: devOnlyErrorDetail(error.message),
    });
  }
});

// @route   POST /api/subscriptions/apply-retention-discount
// @desc    Apply the retention coupon (50% off next invoice) when the
//          user accepts the "Stay for 50% off next month?" offer in
//          the cancellation retention flow. Coupon ID comes from the
//          STRIPE_RETENTION_COUPON_ID env var — create the coupon in
//          the Stripe Dashboard with duration='once' for a single-
//          month discount.
// @access  Private
router.post('/apply-retention-discount', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const couponId = process.env.STRIPE_RETENTION_COUPON_ID;
    if (!couponId) {
      console.error('apply-retention-discount: STRIPE_RETENTION_COUPON_ID not set');
      return res.status(500).json({
        success: false,
        message: 'Retention discount is not configured. Please contact support.',
      });
    }

    const { data: subscription, error: subError } = await getSupabase()
      .from('subscriptions')
      .select('stripe_subscription_id')
      .eq('user_id', userId)
      .in('status', ['active', 'trialing'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subError || !subscription) {
      return res.status(404).json({
        success: false,
        message: 'No active subscription found',
      });
    }

    const result = await subscriptionService.applyRetentionDiscount(
      subscription.stripe_subscription_id,
      couponId,
    );

    if (!result.success) {
      console.error('apply-retention-discount: Stripe failed:', result.error);
      return res.status(500).json({
        success: false,
        message: 'We could not apply the discount. Please try again.',
        error: devOnlyErrorDetail(result.error),
      });
    }

    res.json({
      success: true,
      message: 'Retention discount applied to next invoice',
    });
  } catch (error) {
    console.error('Error applying retention discount:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to apply discount',
      error: devOnlyErrorDetail(error.message),
    });
  }
});

// @route   GET /api/subscriptions/payment-methods
// @desc    Get user's payment methods
// @access  Private
router.get('/payment-methods', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);

    if (!subscriptionDetails.stripeCustomerId) {
      return res.json({
        success: true,
        paymentMethods: []
      });
    }

    const paymentMethodsResult = await subscriptionService.getPaymentMethods(
      subscriptionDetails.stripeCustomerId
    );

    if (!paymentMethodsResult.success) {
      console.error('payment-methods: Stripe failed:', paymentMethodsResult.error);
      return res.status(500).json({
        success: false,
        message: 'Failed to fetch payment methods',
        error: devOnlyErrorDetail(paymentMethodsResult.error)
      });
    }

    res.json({
      success: true,
      paymentMethods: paymentMethodsResult.paymentMethods
    });

  } catch (error) {
    console.error('Error fetching payment methods:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch payment methods',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   POST /api/subscriptions/setup-payment-method
// @desc    Create setup intent for adding payment method
// @access  Private
router.post('/setup-payment-method', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);

    if (!subscriptionDetails.stripeCustomerId) {
      return res.status(400).json({
        success: false,
        message: 'Billing is not set up for this account yet. Please try again.'
      });
    }

    const setupIntentResult = await subscriptionService.createSetupIntent(
      subscriptionDetails.stripeCustomerId
    );

    if (!setupIntentResult.success) {
      console.error('setup-payment-method: Stripe failed:', setupIntentResult.error);
      return res.status(500).json({
        success: false,
        message: 'Failed to create setup intent',
        error: devOnlyErrorDetail(setupIntentResult.error)
      });
    }

    res.json({
      success: true,
      clientSecret: setupIntentResult.clientSecret
    });

  } catch (error) {
    console.error('Error creating setup intent:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create setup intent',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   POST /api/subscriptions/billing-portal
// @desc    Create billing portal session
// @access  Private
router.post('/billing-portal', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);

    if (!subscriptionDetails.stripeCustomerId) {
      return res.status(400).json({
        success: false,
        message: 'Billing is not set up for this account yet. Please try again.'
      });
    }

    const returnUrl = req.body.returnUrl || `${process.env.FRONTEND_URL}/billing`;

    const portalResult = await subscriptionService.createBillingPortalSession(
      subscriptionDetails.stripeCustomerId,
      returnUrl
    );

    if (!portalResult.success) {
      console.error('billing-portal: Stripe failed:', portalResult.error);
      return res.status(500).json({
        success: false,
        message: 'Failed to create billing portal session',
        error: devOnlyErrorDetail(portalResult.error)
      });
    }

    res.json({
      success: true,
      url: portalResult.url
    });

  } catch (error) {
    console.error('Error creating billing portal session:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to create billing portal session',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   POST /api/subscriptions/validate-promo-code
// @desc    Validate a promo code
// @access  Private
router.post('/validate-promo-code', authenticateToken, async (req, res) => {
  try {
    const { promoCode } = req.body;

    if (!promoCode) {
      return res.status(400).json({
        success: false,
        message: 'Promo code is required'
      });
    }

    const validationResult = await subscriptionService.validatePromoCode(promoCode);

    if (!validationResult.success) {
      return res.status(400).json({
        success: false,
        message: validationResult.error || 'Invalid promo code'
      });
    }

    res.json({
      success: true,
      data: {
        valid: validationResult.valid,
        discount: validationResult.discount,
        message: validationResult.message
      }
    });

  } catch (error) {
    console.error('Error validating promo code:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to validate promo code',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   GET /api/subscriptions/trial-eligibility
// @desc    One-time 7-day trial eligibility for this email.
// @access  Private
router.get('/trial-eligibility', authenticateToken, async (req, res) => {
  try {
    const user = req.user;
    
    if (!user.email) {
      return res.status(400).json({
        success: false,
        message: 'User email not found'
      });
    }

    const trialEligibility = await subscriptionService.checkTrialEligibility(user.email);

    // Backstop for legacy accounts: anyone who has EVER had a subscription
    // (trial or paid) — even one created before trial_usage tracking existed,
    // and even if they've since churned back to a free plan — is NOT eligible
    // for a new trial and must NOT see the trial paywall again. trial_usage
    // covers every post-migration subscriber; this covers the pre-migration
    // tail so previously-paying-now-free users stay free without re-gating.
    let trialEligible = trialEligibility.eligible;
    let trialReason = trialEligibility.reason || null;
    if (trialEligible && (await subscriptionService.hasEverSubscribed(user.id))) {
      trialEligible = false;
      trialReason = 'Has prior subscription history';
    }

    // The 3-day trial is the offer for new accounts. The first-day $4.99
    // flash offer only remains for never-paid accounts that can't trial.
    const flashEndsAt = trialEligible ? null : await subscriptionService.getFlashOfferEndsAt(user);
    const creditService = require('../services/creditService');

    res.set('Cache-Control', 'private, no-store');
    res.set('Vary', 'Authorization');
    res.json({
      success: true,
      trialEligible,
      trialDays: creditService.TRIAL_DAYS,
      trialCredits: creditService.TRIAL_CREDITS,
      flashOfferEndsAt: flashEndsAt ? new Date(flashEndsAt).toISOString() : null,
      off10Eligible: false,
      /** @deprecated retained for older clients; always false */
      eligible: false,
      trialReason,
      off10Reason: null,
      reason: trialReason,
      previousTrialDate: trialEligibility.previousTrialDate || null
    });

  } catch (error) {
    console.error('Error checking trial eligibility:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to check trial eligibility',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @route   GET /api/subscriptions/usage
// @desc    Get user's usage statistics
// @access  Private
router.get('/usage', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const subscriptionDetails = await subscriptionService.getUserSubscriptionDetails(userId);
    const planLimits = subscriptionService.PLAN_LIMITS[subscriptionService.normalizePlanForLimits(subscriptionDetails.plan)] || subscriptionService.PLAN_LIMITS.free;

    const { periodStart, periodEnd, daysUntilReset } = await subscriptionService.getUsagePeriod(userId);

    // Free preview features (analyses, citations, study packs) count over
    // the account lifetime — they never reset. Documents/storage stay on
    // the rolling period. Paid plans always use their billing period.
    const isFreePlan = !subscriptionService.isPaidSubscriptionTier(subscriptionDetails.plan);
    const previewPeriodStart = (isFreePlan && subscriptionService.FREE_PREVIEW_LIFETIME)
      ? subscriptionService.FREE_LIFETIME_EPOCH
      : periodStart;

    // Use service role key to bypass RLS for usage statistics
    // This is safe because user is already authenticated via JWT
    const { createClient } = require('@supabase/supabase-js');
    const supabaseServiceRole = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY
    );

    // Get documents uploaded this period
    const { data: documents, error: docsError } = await supabaseServiceRole
      .from('documents')
      .select('id, file_size')
      .eq('user_id', userId)
      .gte('created_at', periodStart);

    // Get analyses performed this period (lifetime for free previews)
    const { data: analyses, error: analysesError } = await supabaseServiceRole
      .from('document_analyses')
      .select('id')
      .eq('user_id', userId)
      .gte('created_at', previewPeriodStart);

    // Get citation searches this period (lifetime for free previews)
    const { data: citationSearches, error: citationsError } = await supabaseServiceRole
      .from('citation_searches')
      .select('id')
      .eq('user_id', userId)
      .gte('created_at', previewPeriodStart);

    // Get study pack generations this period (recorded in quiz_usage with quiz_type='study_pack')
    const { data: studyPacks, error: studyPacksError } = await supabaseServiceRole
      .from('quiz_usage')
      .select('id')
      .eq('user_id', userId)
      .eq('quiz_type', 'study_pack')
      .gte('created_at', previewPeriodStart);

    // Calculate current storage used (only existing documents - decreases when files are deleted)
    const { data: currentDocuments, error: currentDocsError } = await supabaseServiceRole
      .from('documents')
      .select('file_size')
      .eq('user_id', userId);

    const documentsUploaded = documents ? documents.length : 0;
    const documentsAnalyzed = analyses ? analyses.length : 0;
    const citationSearchesUsed = citationSearches ? citationSearches.length : 0;
    const studyPacksGenerated = studyPacks ? studyPacks.length : 0;
    const storageUsed = currentDocuments ? currentDocuments.reduce((total, doc) => total + (doc.file_size || 0), 0) : 0;

    const isPaid = subscriptionService.isPaidSubscriptionTier(subscriptionDetails.plan);

    // Pro/Premium: combined pool (analyses + citations + study packs) and combined words (humanize + summarize)
    let combinedActionsUsed, combinedActionsRemaining, combinedWordsUsed, combinedWordsRemaining;
    // Credits: 1 per analysis, study pack or citation search. Paid plans
    // include rollover and the trial's 3 credits; free accounts have none.
    const creditService = require('../services/creditService');
    let credits;
    try {
      credits = await creditService.getCreditState(userId);
    } catch (creditErr) {
      console.error('usage: credit state failed:', creditErr);
      const fallbackTotal = isPaid ? planLimits.combinedActionsPerMonth || 0 : 0;
      const fallbackUsed = isPaid ? documentsAnalyzed + citationSearchesUsed + studyPacksGenerated : 0;
      credits = {
        plan: isPaid ? subscriptionService.normalizePlanForLimits(subscriptionDetails.plan) : 'free',
        total: fallbackTotal,
        used: fallbackUsed,
        remaining: Math.max(0, fallbackTotal - fallbackUsed),
        rollover: 0,
        allowance: fallbackTotal,
        cap: creditService.CREDIT_CAP,
        isTrial: false,
        isPaused: false,
        cancelAtPeriodEnd: false,
        nextTopUp: fallbackTotal,
        wouldLoseAtRenewal: 0,
        periodEnd,
        daysUntilReset,
        trialCredits: creditService.TRIAL_CREDITS,
        trialDays: creditService.TRIAL_DAYS,
      };
    }
    if (isPaid && planLimits.combinedActionsPerMonth) {
      combinedActionsUsed = credits.used;
      combinedActionsRemaining = credits.remaining;

      // Get humanize + summarize words for combined words pool
      const { data: humanizeData } = await supabaseServiceRole
        .from('humanize_usage')
        .select('words_count')
        .eq('user_id', userId)
        .gte('created_at', periodStart);
      const { data: summarizeData } = await supabaseServiceRole
        .from('summarize_usage')
        .select('words_count')
        .eq('user_id', userId)
        .gte('created_at', periodStart);
      const humanizeWords = (humanizeData || []).reduce((s, r) => s + (r.words_count || 0), 0);
      const summarizeWords = (summarizeData || []).reduce((s, r) => s + (r.words_count || 0), 0);
      combinedWordsUsed = humanizeWords + summarizeWords;
      combinedWordsRemaining = Math.max(0, (planLimits.combinedWordsPerMonth || 0) - combinedWordsUsed);
    }

    // Remaining usage. Analyses, citations and study packs all spend the
    // same credits, so free accounts see their free-week balance on each.
    const uploadsRemaining = planLimits.documentsPerMonth === -1 ? -1 : Math.max(0, planLimits.documentsPerMonth - documentsUploaded);
    const creditFeatureRemaining = (limit, used) => {
      if (!isPaid) return credits.remaining;
      return limit === -1 ? -1 : Math.max(0, limit - used);
    };
    const analysesRemaining = creditFeatureRemaining(planLimits.analysesPerMonth, documentsAnalyzed);
    const citationsRemaining = creditFeatureRemaining(planLimits.citationSearchesPerMonth, citationSearchesUsed);
    const studyPacksRemaining = creditFeatureRemaining(planLimits.studyPackGenerationsPerMonth, studyPacksGenerated);
    const storageRemaining = planLimits.maxTotalStorage ? Math.max(0, planLimits.maxTotalStorage - storageUsed) : -1;

    const payload = {
      success: true,
      documentsUploaded,
      documentsAnalyzed,
      citationSearchesUsed,
      studyPacksGenerated,
      storageUsed,
      storageLimit: planLimits.maxTotalStorage,
      storageRemaining,
      uploadsRemaining,
      analysesRemaining,
      citationsRemaining,
      studyPacksRemaining,
      plan: subscriptionDetails.plan,
      planLimits,
      periodEnd,
      daysUntilReset,
      // Free accounts spend free-week credits that expire (credits.freeExpiresAt);
      // nothing is a lifetime preview any more.
      previewsAreLifetime: false,
      credits
    };
    if (isPaid) {
      payload.combinedActionsUsed = combinedActionsUsed;
      payload.combinedActionsRemaining = combinedActionsRemaining;
      payload.combinedWordsUsed = combinedWordsUsed;
      payload.combinedWordsRemaining = combinedWordsRemaining;
    }
    res.json(payload);

  } catch (error) {
    console.error('Error fetching usage statistics:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch usage statistics',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

module.exports = router;