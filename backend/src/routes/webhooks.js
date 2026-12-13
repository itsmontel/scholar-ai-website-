const express = require('express');
const router = express.Router();
const subscriptionService = require('../services/subscriptionService');
const creditService = require('../services/creditService');
const { query } = require('../database/connection');

// Single source of truth for status-aware plan resolution lives in
// subscriptionService — same helper is used by syncCheckoutSessionForUser and
// reconcileSubscriptions, so all paths converge on identical logic.
const { resolveEffectivePlan } = subscriptionService;
const { isMarketingEmailBlocked } = require('../services/marketingUnsubscribeService');

async function persistLibraryForeverIfPaid(userId, plan) {
  await subscriptionService.ensurePaidLibraryPermanent(userId, plan);
}

// @route   GET /api/webhooks/test
// @desc    Test webhook endpoint
// @access  Public
router.get('/test', (req, res) => {
  res.json({ 
    success: true, 
    message: 'Webhook endpoint is working!',
    timestamp: new Date().toISOString()
  });
});

// @route   POST /api/webhooks/stripe
// @desc    Handle Stripe webhook events
// @access  Public (but verified with signature)
router.post('/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const signature = req.headers['stripe-signature'];
    const payload = req.body;

    // Verify webhook signature
    const verificationResult = subscriptionService.verifyWebhookSignature(payload, signature);
    
    if (!verificationResult.success) {
      console.error('Webhook signature verification failed:', verificationResult.error);
      return res.status(400).json({ error: 'Invalid signature' });
    }

    const event = verificationResult.event;
    console.log(`Received Stripe webhook: ${event.type}`);

    // Handle different event types
    switch (event.type) {
      case 'checkout.session.completed':
        await handleCheckoutSessionCompleted(event.data.object);
        break;
      
      case 'customer.subscription.created':
        await handleSubscriptionCreated(event.data.object);
        break;
      
      case 'customer.subscription.updated':
        await handleSubscriptionUpdated(event.data.object);
        break;
      
      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(event.data.object);
        break;
      
      case 'invoice.payment_succeeded':
        await handleInvoicePaymentSucceeded(event.data.object);
        break;
      
      case 'invoice.payment_failed':
        await handleInvoicePaymentFailed(event.data.object);
        break;
      
      case 'customer.subscription.trial_will_end':
        await handleTrialWillEnd(event.data.object);
        break;
      
      default:
        console.log(`Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });

  } catch (error) {
    console.error('🔥 WEBHOOK ERROR: Error processing webhook:', error);
    console.error('🔥 WEBHOOK ERROR: Stack trace:', error.stack);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});

/**
 * Keep the credit balance in step with the subscription. Paid: apply any
 * rollover now rather than on the user's next visit. Free: reset to 0.
 * Never fails the webhook.
 */
async function syncCredits(userId, plan, subscription) {
  try {
    if (subscriptionService.isPaidSubscriptionTier(plan)) {
      await creditService.getCreditState(userId, { subscription });
    } else {
      await creditService.resetCredits(userId);
    }
  } catch (err) {
    console.error('Webhook: credit sync failed (non-fatal):', err);
  }
}

// Handle successful checkout session
async function handleCheckoutSessionCompleted(session) {
  try {
    // A credit top-up is a one-off payment with no subscription behind it.
    if (session?.metadata?.kind === 'credit_topup') {
      if (session.payment_status !== 'paid') return;
      const creditService = require('../services/creditService');
      const result = await creditService.grantTopUp(session.metadata.user_id, session.metadata.pack, session.id);
      console.log(`Top-up ${session.id}: ${result.granted ? `granted ${result.credits} credits` : result.reason}`);
      return;
    }

    // Get customer ID from session
    const customerId = session.customer;
    
    // Find user by Stripe customer ID using Supabase client directly
    const { getSupabase } = require('../database/connection');
    const supabase = getSupabase();
    
    const { data: users, error: userError } = await supabase
      .from('users')
      .select('id, email')
      .eq('stripe_customer_id', customerId);
    
    if (userError) {
      console.error('🔥 WEBHOOK ERROR: Failed to find user:', userError);
      return;
    }
    
    const userResult = { rows: users };

    if (userResult.rows.length === 0) {
      console.error('Webhook: User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];

    // Get subscription details from Stripe
    const subscriptionId = session.subscription;
    if (!subscriptionId) {
      console.error('🔥 WEBHOOK ERROR: No subscription ID in checkout session');
      return;
    }

    const stripeResult = await subscriptionService.getStripeSubscription(subscriptionId);
    if (!stripeResult.success) {
      console.error('🔥 WEBHOOK ERROR: Failed to fetch subscription from Stripe:', stripeResult.error);
      return;
    }

    const subscription = stripeResult.subscription;

    // Determine plan based on Stripe status + price ID
    const plan = resolveEffectivePlan(subscription);

    // Update user's subscription plan and mark onboarding complete (they subscribed = past onboarding)
    await query(
      'UPDATE users SET subscription_plan = $1, subscription_status = $2, onboarding_completed = true WHERE id = $3',
      [plan, subscription.status, user.id]
    );
    await persistLibraryForeverIfPaid(user.id, plan);

    // Funnel: a trial or a paid plan started. Recorded here as well as on
    // customer.subscription.created, because the first trial (2026-12-13)
    // came through this handler only. Count distinct users when reading.
    require('./events').recordServerEvent(
      subscription.status === 'trialing' ? 'trial_started' : 'subscription_started',
      user.id,
      { plan, status: subscription.status, source: 'checkout' },
    );

    // Record subscription in database using PostgreSQL
    try {
      const cancelAtPeriodEnd = Boolean(subscription.cancel_at_period_end);
      await query(
        `INSERT INTO subscriptions (user_id, stripe_subscription_id, stripe_customer_id, plan, status, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
         ON CONFLICT (stripe_subscription_id) DO UPDATE SET
         plan = EXCLUDED.plan,
         status = EXCLUDED.status,
         current_period_start = EXCLUDED.current_period_start,
         current_period_end = EXCLUDED.current_period_end,
         cancel_at_period_end = EXCLUDED.cancel_at_period_end,
         updated_at = NOW()`,
        [
          user.id,
          subscriptionId,
          customerId,
          plan,
          subscription.status,
          new Date(subscription.current_period_start * 1000),
          new Date(subscription.current_period_end * 1000),
          cancelAtPeriodEnd
        ]
      );
    } catch (subError) {
      console.error('Error recording subscription:', subError);
    }

    // Record first-time discount usage (prevents same email from getting OFF10 again after account deletion).
    try {
      await subscriptionService.recordTrialUsage(user.email, customerId, plan);
    } catch (discountError) {
      // Duplicate/ignore expected if already recorded
      if (discountError?.code !== '23505') {
        console.error('🔥 WEBHOOK: Error recording discount usage (non-fatal):', discountError);
      }
    }

  } catch (error) {
    console.error('Error handling checkout session completed:', error);
  }
}

// Handle subscription created
async function handleSubscriptionCreated(subscription) {
  try {
    // Find user by customer ID using PostgreSQL
    const userResult = await query(
      'SELECT id, email FROM users WHERE stripe_customer_id = $1',
      [subscription.customer]
    );

    if (userResult.rows.length === 0) {
      console.error('User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];

    // Determine plan based on Stripe status + price ID
    const plan = resolveEffectivePlan(subscription);

    // Update user's subscription plan + flip onboarding_completed.
    // The latter is also set by checkout.session.completed, but the
    // two webhooks can fire in either order, so set it here too —
    // belt-and-suspenders ensures the user is never bounced back to
    // /onboarding after their trial activates.
    await query(
      'UPDATE users SET subscription_plan = $1, subscription_status = $2, onboarding_completed = true WHERE id = $3',
      [plan, subscription.status, user.id]
    );
    await persistLibraryForeverIfPaid(user.id, plan);
    await syncCredits(user.id, plan, subscription);

    // checkout.session.completed records this too. Recording it here as
    // well means one missed webhook can't leave a trial unrecorded, which
    // would let the same email trial again after deleting the account.
    // Funnel: the server's record of a trial or a paid plan starting.
    require('./events').recordServerEvent(
      subscription.status === 'trialing' ? 'trial_started' : 'subscription_started',
      user.id,
      { plan, status: subscription.status },
    );

    if (subscription.status === 'trialing' && user.email) {
      try {
        await subscriptionService.recordTrialUsage(user.email, subscription.customer, plan);
      } catch (trialError) {
        console.error('Error recording trial usage from subscription.created (non-fatal):', trialError);
      }
    }

  } catch (error) {
    console.error('Error handling subscription created:', error);
  }
}

// Handle subscription updated
async function handleSubscriptionUpdated(subscription) {
  try {
    // Find user by customer ID using PostgreSQL
    const userResult = await query(
      'SELECT id, email FROM users WHERE stripe_customer_id = $1',
      [subscription.customer]
    );

    if (userResult.rows.length === 0) {
      console.error('User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];

    // Determine plan based on Stripe status + price ID. If the subscription has
    // dropped into a non-access state (canceled, unpaid, incomplete_expired)
    // this returns 'free' even though the price ID is still on a paid tier.
    const plan = resolveEffectivePlan(subscription);

    // Update subscription in database using PostgreSQL
    const cancelAtPeriodEnd = Boolean(subscription.cancel_at_period_end);
    // Funnel: cancelled while still in the free trial (may repeat on later updates; count distinct users).
    if (cancelAtPeriodEnd && subscription.status === 'trialing') {
      require('./events').recordServerEvent('trial_canceled', user.id, { plan, status: subscription.status });
    }
    await query(
      `UPDATE subscriptions SET
        plan = $1,
        status = $2,
        current_period_start = $3,
        current_period_end = $4,
        cancel_at_period_end = $5,
        updated_at = NOW()
      WHERE stripe_subscription_id = $6`,
      [
        plan,
        subscription.status,
        new Date(subscription.current_period_start * 1000),
        new Date(subscription.current_period_end * 1000),
        cancelAtPeriodEnd,
        subscription.id
      ]
    );

    // Update user's subscription plan using PostgreSQL
    await query(
      'UPDATE users SET subscription_plan = $1, subscription_status = $2 WHERE id = $3',
      [plan, subscription.status, user.id]
    );
    if (plan === 'free') {
      await subscriptionService.startDowngradeMaterialExpiry(user.id);
    } else {
      await persistLibraryForeverIfPaid(user.id, plan);
    }
    // Renewals roll unused credits into the new period; a lapsed plan resets them.
    await syncCredits(user.id, plan, subscription);

    // If user downgraded to free plan, add them to email subscription list (if not unsubscribed)
    if (plan === 'free' && user.email) {
      try {
        const normalizedEmail = user.email.toLowerCase().trim();

        if (await isMarketingEmailBlocked(normalizedEmail)) {
          // Permanent blocklist — never re-add for marketing.
        } else {
        // Check if email is already unsubscribed
        const unsubscribeCheck = await query(
          'SELECT id, is_subscribed FROM email_subscriptions WHERE email = $1',
          [normalizedEmail]
        );

        if (unsubscribeCheck.rows.length === 0) {
          // Email not in list, add it
          await query(
            `INSERT INTO email_subscriptions (email, user_id, is_subscribed, subscription_type, created_at, updated_at)
             VALUES ($1, $2, true, 'marketing', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (email) DO UPDATE SET user_id = $2, is_subscribed = true, updated_at = CURRENT_TIMESTAMP`,
            [normalizedEmail, user.id]
          );
        } else if (unsubscribeCheck.rows[0].is_subscribed === false) {
          // Email exists but is unsubscribed - don't add them back
        } else {
          // Email exists and is subscribed, update user_id if needed
          await query(
            'UPDATE email_subscriptions SET user_id = $1, updated_at = CURRENT_TIMESTAMP WHERE email = $2',
            [user.id, normalizedEmail]
          );
        }
        }
      } catch (emailSubError) {
        console.error('Error adding user to email subscription list after webhook update:', emailSubError);
        // Don't fail the webhook if email subscription fails
      }
    }

  } catch (error) {
    console.error('Error handling subscription updated:', error);
  }
}

// Handle subscription deleted
async function handleSubscriptionDeleted(subscription) {
  try {
    // Find user by customer ID using PostgreSQL
    const userResult = await query(
      'SELECT id FROM users WHERE stripe_customer_id = $1',
      [subscription.customer]
    );

    if (userResult.rows.length === 0) {
      console.error('User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];

    // Funnel: the plan (or the trial) has ended.
    require('./events').recordServerEvent('subscription_ended', user.id, { status: subscription.status });

    // Update subscription status in database using PostgreSQL
    await query(
      `UPDATE subscriptions SET
        status = 'canceled',
        canceled_at = NOW()
      WHERE stripe_subscription_id = $1`,
      [subscription.id]
    );

    // Get user email before downgrading
    const userEmailResult = await query(
      'SELECT email FROM users WHERE id = $1',
      [user.id]
    );

    // Downgrade user to free plan using PostgreSQL
    await query(
      'UPDATE users SET subscription_plan = $1, subscription_status = $2 WHERE id = $3',
      ['free', 'canceled', user.id]
    );
    await subscriptionService.startDowngradeMaterialExpiry(user.id);
    // Cancelling ends the plan and its credits: the balance goes back to 0.
    await syncCredits(user.id, 'free', subscription);

    // Add user to email subscription list if they haven't unsubscribed
    if (userEmailResult.rows.length > 0 && userEmailResult.rows[0].email) {
      try {
        const normalizedEmail = userEmailResult.rows[0].email.toLowerCase().trim();

        if (await isMarketingEmailBlocked(normalizedEmail)) {
          // Permanent blocklist — never re-add for marketing.
        } else {
        // Check if email is already unsubscribed
        const unsubscribeCheck = await query(
          'SELECT id, is_subscribed FROM email_subscriptions WHERE email = $1',
          [normalizedEmail]
        );

        if (unsubscribeCheck.rows.length === 0) {
          // Email not in list, add it
          await query(
            `INSERT INTO email_subscriptions (email, user_id, is_subscribed, subscription_type, created_at, updated_at)
             VALUES ($1, $2, true, 'marketing', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (email) DO UPDATE SET user_id = $2, is_subscribed = true, updated_at = CURRENT_TIMESTAMP`,
            [normalizedEmail, user.id]
          );
        } else if (unsubscribeCheck.rows[0].is_subscribed === false) {
          // Email exists but is unsubscribed - don't add them back
        } else {
          // Email exists and is subscribed, update user_id if needed
          await query(
            'UPDATE email_subscriptions SET user_id = $1, updated_at = CURRENT_TIMESTAMP WHERE email = $2',
            [user.id, normalizedEmail]
          );
        }
        }
      } catch (emailSubError) {
        console.error('Error adding user to email subscription list after webhook downgrade:', emailSubError);
        // Don't fail the webhook if email subscription fails
      }
    }

  } catch (error) {
    console.error('Error handling subscription deleted:', error);
  }
}

// Handle successful invoice payment
async function handleInvoicePaymentSucceeded(invoice) {
  try {
    // Find user by customer ID using PostgreSQL
    const userResult = await query(
      'SELECT id FROM users WHERE stripe_customer_id = $1',
      [invoice.customer]
    );

    if (userResult.rows.length === 0) {
      console.error('User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];

    // Funnel: money actually taken. A trial's $0 first invoice is not counted;
    // the first charge after a trial has reason 'subscription_cycle'.
    if (Number(invoice.amount_paid) > 0) {
      require('./events').recordServerEvent('payment_succeeded', user.id, {
        amount: Math.round(Number(invoice.amount_paid)) / 100,
        reason: typeof invoice.billing_reason === 'string' ? invoice.billing_reason : undefined,
      });
    }

    // Update subscription status to active using PostgreSQL
    await query(
      `UPDATE subscriptions SET status = 'active'
       WHERE stripe_customer_id = $1 AND status = 'past_due'`,
      [invoice.customer]
    );

    // Update user status to active
    await query(
      'UPDATE users SET subscription_status = $1 WHERE id = $2',
      ['active', user.id]
    );

  } catch (error) {
    console.error('Error handling invoice payment succeeded:', error);
  }
}

// Handle failed invoice payment
async function handleInvoicePaymentFailed(invoice) {
  try {
    // Find user by customer ID using PostgreSQL
    const userResult = await query(
      'SELECT id FROM users WHERE stripe_customer_id = $1',
      [invoice.customer]
    );

    if (userResult.rows.length === 0) {
      console.error('User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];

    // Update subscription status to past_due using PostgreSQL
    await query(
      `UPDATE subscriptions SET status = 'past_due'
       WHERE stripe_customer_id = $1`,
      [invoice.customer]
    );

    // Update user status to past_due
    await query(
      'UPDATE users SET subscription_status = $1 WHERE id = $2',
      ['past_due', user.id]
    );

  } catch (error) {
    console.error('Error handling invoice payment failed:', error);
  }
}

// Handle trial will end (fires ~3 days before trial expires).
// We don't downgrade here — the actual downgrade happens via subsequent
// `customer.subscription.updated` (status flip) or `customer.subscription.deleted`,
// and the daily reconciliation cron is the safety net if those are missed.
async function handleTrialWillEnd(subscription) {
  try {
    const userResult = await query(
      'SELECT id, email FROM users WHERE stripe_customer_id = $1',
      [subscription.customer]
    );

    if (userResult.rows.length === 0) {
      console.error('User not found for Stripe customer');
      return;
    }

    const user = userResult.rows[0];
    const trialEnd = subscription.trial_end ? new Date(subscription.trial_end * 1000) : null;
    console.log(`Trial ending soon for user ${user.id} (${user.email}) at ${trialEnd?.toISOString()}`);

    // TODO: Send notification email about trial ending

  } catch (error) {
    console.error('Error handling trial will end:', error);
  }
}

module.exports = router;