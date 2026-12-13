const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const aiAnalysisService = require('../services/aiAnalysisService');
const { searchSources } = require('../services/sourceSearchService');
const subscriptionService = require('../services/subscriptionService');

const router = express.Router();

/**
 * Essay writing: "start an essay" (thesis + outline) and help while writing
 * (paragraph starters, clearer/shorter/more formal rewrites).
 *
 * These are many small AI calls rather than one big one, so they have their
 * own monthly allowance instead of spending credits. Uses are logged in the
 * humanize_usage table (the humanizer is retired) with words_count 0, so they
 * never eat into the summarizer word pool.
 */
const LIMITS = {
  // Free suggestions: 5 a day, and no more than 15 in a month.
  free: { plans: 2, helps: 10, suggests: 5, suggestsMonth: 15, autoChecks: 3 },
  pro: { plans: 100, helps: 500, suggests: 300, autoChecks: 60 },
  premium: { plans: 250, helps: 1000, suggests: 300, autoChecks: 60 },
};
const PLAN_MODE = 'essay_plan';
const HELP_MODE = 'writing_help';
/** Next-sentence suggestions while typing. Counted per day, apart from the monthly helps. */
const SUGGEST_MODE = 'writing_suggest';
/** Paragraph checks the editor runs by itself when a paragraph is finished. Counted per day. */
const AUTO_MODE = 'writing_auto';
const HELP_KINDS = ['start', 'next', 'check', 'clearer', 'shorter', 'formal', 'fix', 'continue', 'expand', 'counter', 'estimate'];
/** Paid plans and the free trial only. */
const PAID_KINDS = ['continue', 'expand', 'counter', 'estimate'];
/** On the free plan these work on the first paragraph of the outline only. */
const FIRST_PARAGRAPH_KINDS = ['start', 'next', 'check'];
/** A grade estimate reads the whole draft. */
const ESTIMATE_MIN_WORDS = 200;
const ESTIMATE_MAX_WORDS = 12000;
const startOfDay = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.toISOString(); };
/** What the client shows a lock for. The wording of the offer (trial or Pro) is the client's. */
const lockedResponse = (res, feature) => res.status(403).json({
  success: false,
  locked: true,
  upgrade: true,
  feature,
  message: 'This part of the essay writer comes with Pro.',
});
/** A paragraph check reads one section of the draft, not a whole essay. */
const CHECK_MIN_WORDS = 40;
const CHECK_MAX_WORDS = 900;

/** Which allowance this account has: free, pro or premium. */
const tierOf = (req) => {
  const n = subscriptionService.normalizePlanForLimits(req.user?.subscription_plan || req.user?.plan || 'free');
  return n === 'premium' ? 'premium' : n === 'pro' ? 'pro' : 'free';
};
const isPaid = (req) => tierOf(req) !== 'free';

const db = () => {
  const { createClient } = require('@supabase/supabase-js');
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY);
};

/** Uses of one mode since the start of the account's current period. Fails open (0) so a count error never blocks writing. */
async function usedThisPeriod(userId, mode, periodStart) {
  try {
    const { count, error } = await db()
      .from('humanize_usage')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('mode', mode)
      .gte('created_at', periodStart);
    if (error) throw error;
    return count || 0;
  } catch (err) {
    console.error('writing usage count failed:', err?.message || err);
    return 0;
  }
}

/** "Dec 20", for "More arrive on Dec 20". */
const resetDay = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : null;
};

function record(userId, mode, detail) {
  db().from('humanize_usage')
    .insert({ user_id: userId, words_count: 0, mode, intensity: String(detail || '').slice(0, 20) })
    .then(({ error }) => { if (error) console.error('writing usage insert failed:', error.message); })
    .catch((err) => console.error('writing usage insert failed:', err?.message || err));
}

async function usageFor(req) {
  const limits = LIMITS[tierOf(req)];
  let period = null;
  try { period = await subscriptionService.getUsagePeriod(req.user.id); } catch (err) { console.error('writing usage period failed:', err?.message || err); }
  const since = period?.periodStart || new Date(Date.now() - 30 * 864e5).toISOString();
  const [plans, helps, suggests, suggestsMonth] = await Promise.all([
    usedThisPeriod(req.user.id, PLAN_MODE, since),
    usedThisPeriod(req.user.id, HELP_MODE, since),
    usedThisPeriod(req.user.id, SUGGEST_MODE, startOfDay()),
    limits.suggestsMonth ? usedThisPeriod(req.user.id, SUGGEST_MODE, since) : Promise.resolve(0),
  ]);
  const monthLeft = limits.suggestsMonth ? Math.max(0, limits.suggestsMonth - suggestsMonth) : null;
  const dayLeft = Math.max(0, limits.suggests - suggests);
  return {
    /** Next-sentence suggestions: a daily allowance and, on the free plan, a monthly one on top. */
    suggestsLimit: limits.suggests,
    suggestsLeft: monthLeft == null ? dayLeft : Math.min(dayLeft, monthLeft),
    suggestsMonthLimit: limits.suggestsMonth || null,
    suggestsMonthLeft: monthLeft,
    paid: isPaid(req),
    plansUsed: plans,
    plansLimit: limits.plans,
    plansLeft: Math.max(0, limits.plans - plans),
    helpsUsed: helps,
    helpsLimit: limits.helps,
    helpsLeft: Math.max(0, limits.helps - helps),
    /** When both allowances start again. */
    resetsAt: period?.periodEnd || null,
  };
}

/** The limit message, with the day the allowance comes back. */
function limitMessage(usage, what) {
  const day = resetDay(usage.resetsAt);
  const outlines = what === 'outlines';
  const n = outlines ? usage.plansLimit : usage.helpsLimit;
  const noun = outlines ? 'outlines' : 'writing helps';
  if (usage.paid) {
    return `You have used all ${n} ${noun} for this period. ${day ? `More arrive on ${day}.` : 'More arrive when your plan renews.'}`;
  }
  const pro = outlines ? LIMITS.pro.plans : LIMITS.pro.helps;
  return `You have used your ${n} free ${noun} this month. ${day ? `They come back on ${day}. ` : ''}Pro gives you ${pro} a month.`;
}

// @route   GET /api/writing/usage
// @desc    How much essay-writing help this account has left this period
router.get('/usage', authenticateToken, async (req, res) => {
  try {
    res.json({ success: true, data: await usageFor(req) });
  } catch (error) {
    console.error('writing usage error:', error);
    res.status(500).json({ success: false, message: 'Could not load your writing help allowance.' });
  }
});

// @route   POST /api/writing/plan
// @desc    Three possible theses for an essay question, each with an outline
router.post('/plan', authenticateToken, async (req, res) => {
  try {
    const { question, essayType, wordTarget, brief } = req.body || {};
    const q = typeof question === 'string' ? question.trim() : '';
    if (q.length < 12) {
      return res.status(400).json({ success: false, message: 'Type or paste the essay question first (a full sentence works best).' });
    }
    if (q.length > 2000) {
      return res.status(400).json({ success: false, message: 'That question is too long. Paste just the question, not the whole brief.' });
    }
    const usage = await usageFor(req);
    if (usage.plansLeft <= 0) {
      return res.status(429).json({
        success: false,
        message: limitMessage(usage, 'outlines'),
        upgrade: !usage.paid,
        usage,
      });
    }
    const plan = await aiAnalysisService.generateEssayPlan({ question: q, essayType, wordTarget, brief: typeof brief === 'string' ? brief : '' });
    record(req.user.id, PLAN_MODE, 'plan');
    res.json({ success: true, data: { ...plan, usage: { ...usage, plansUsed: usage.plansUsed + 1, plansLeft: usage.plansLeft - 1 } } });
  } catch (error) {
    console.error('writing plan error:', error);
    res.status(500).json({ success: false, message: error.message || 'Could not build the outline. Try again.' });
  }
});

/** Where a paragraph sits in the essay, sent with "what next". Anything odd is dropped rather than trusted. */
function cleanPlace(p) {
  if (!p || typeof p !== 'object') return null;
  const int = (v, max) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(max, Math.round(Number(v)))) : 0);
  const outline = (Array.isArray(p.outline) ? p.outline : []).slice(0, 20).map((h) => (typeof h === 'string' ? h.slice(0, 120) : '')).filter(Boolean);
  const total = int(p.total, 20);
  if (!total) return null;
  return { index: int(p.index, total - 1), total, outline, words: int(p.words, 5000), target: int(p.target, 5000), citations: int(p.citations, 200) };
}

// @route   POST /api/writing/help
// @desc    A paragraph starter, a paragraph check, a clearer/shorter/more formal version of a selected passage, or one sentence rewritten to fix a problem a check found
router.post('/help', authenticateToken, async (req, res) => {
  try {
    const { kind, question, thesis, heading, goal, context, selection, instruction, place, section, auto } = req.body || {};
    if (!HELP_KINDS.includes(kind)) {
      return res.status(400).json({ success: false, message: 'Unknown kind of help.' });
    }
    // Free: the outline, and coaching and checks on the first paragraph. The rest comes with the trial.
    if (!isPaid(req)) {
      if (PAID_KINDS.includes(kind)) return lockedResponse(res, kind);
      if (FIRST_PARAGRAPH_KINDS.includes(kind) && Number(section) > 0) return lockedResponse(res, 'coach');
    }
    if (kind === 'estimate') {
      const sel = typeof selection === 'string' ? selection.trim() : '';
      const words = sel ? sel.split(/\s+/).length : 0;
      if (words < ESTIMATE_MIN_WORDS) return res.status(400).json({ success: false, message: 'Write more of the essay first. An estimate needs a nearly finished draft.' });
      if (words > ESTIMATE_MAX_WORDS) return res.status(400).json({ success: false, message: `This draft is over ${ESTIMATE_MAX_WORDS.toLocaleString('en-US')} words, which is too long to estimate.` });
    } else if (kind === 'check') {
      const sel = typeof selection === 'string' ? selection.trim() : '';
      const words = sel ? sel.split(/\s+/).length : 0;
      if (words < CHECK_MIN_WORDS) return res.status(400).json({ success: false, message: `Write at least ${CHECK_MIN_WORDS} words in this paragraph first, then check it.` });
      if (words > CHECK_MAX_WORDS) return res.status(400).json({ success: false, message: `This section is over ${CHECK_MAX_WORDS} words. Split it into two paragraphs in your outline and check each one.` });
    } else if (kind === 'next') {
      // What the student has written of this paragraph so far.
      const sel = typeof selection === 'string' ? selection.trim() : '';
      const words = sel ? sel.split(/\s+/).length : 0;
      if (words < 5) return res.status(400).json({ success: false, message: 'Write a little of this paragraph first, then ask what to write next.' });
      if (words > CHECK_MAX_WORDS) return res.status(400).json({ success: false, message: `This paragraph is over ${CHECK_MAX_WORDS} words. Check it instead.` });
    } else if (kind !== 'start') {
      const sel = typeof selection === 'string' ? selection.trim() : '';
      const words = sel ? sel.split(/\s+/).length : 0;
      if (words < 3) return res.status(400).json({ success: false, message: 'Select at least a few words to get help with them.' });
      if (words > 250) return res.status(400).json({ success: false, message: 'Select a shorter passage: one paragraph at most.' });
      if (kind === 'fix' && !(typeof instruction === 'string' && instruction.trim())) return res.status(400).json({ success: false, message: 'Say what to fix first.' });
    }
    const usage = await usageFor(req);
    // A check the editor ran by itself has its own daily allowance and never spends a writing help.
    const isAuto = kind === 'check' && auto === true;
    if (isAuto) {
      const done = await usedThisPeriod(req.user.id, AUTO_MODE, startOfDay());
      if (done >= LIMITS[tierOf(req)].autoChecks) {
        return res.status(429).json({ success: false, quiet: true, message: 'Automatic checks are done for today. You can still check a paragraph yourself.', usage });
      }
    } else if (usage.helpsLeft <= 0) {
      return res.status(429).json({
        success: false,
        message: limitMessage(usage, 'helps'),
        upgrade: !usage.paid,
        usage,
      });
    }
    const result = await aiAnalysisService.generateWritingHelp({ kind, question, thesis, heading, goal, context, selection, instruction: typeof instruction === 'string' ? instruction.slice(0, 500) : '', place: cleanPlace(place) });
    record(req.user.id, isAuto ? AUTO_MODE : HELP_MODE, kind);
    const after = isAuto ? usage : { ...usage, helpsUsed: usage.helpsUsed + 1, helpsLeft: usage.helpsLeft - 1 };
    res.json({ success: true, data: { kind, ...result, usage: after } });
  } catch (error) {
    console.error('writing help error:', error);
    res.status(500).json({ success: false, message: error.message || 'Could not get a suggestion. Try again.' });
  }
});

// @route   POST /api/writing/suggest
// @desc    The next few words while typing: the rest of the sentence, or the one after it
router.post('/suggest', authenticateToken, async (req, res) => {
  try {
    const { question, thesis, heading, goal, before } = req.body || {};
    const text = typeof before === 'string' ? before : '';
    if (text.length > 6000) return res.status(400).json({ success: false, message: 'Too much text.' });
    const limits = LIMITS[tierOf(req)];
    const usage = await usageFor(req);
    if (usage.suggestsLeft <= 0) {
      const monthOut = usage.suggestsMonthLeft === 0;
      const day = resetDay(usage.resetsAt);
      return res.status(429).json({
        success: false,
        message: isPaid(req)
          ? 'Suggestions are done for today. They come back tomorrow.'
          : monthOut
            ? `You have used this month's ${limits.suggestsMonth} free suggestions. ${day ? `They come back on ${day}.` : 'They come back next month.'}`
            : `You have used today's ${limits.suggests} free suggestions. They come back tomorrow.`,
        upgrade: !isPaid(req),
        left: 0,
        limit: limits.suggests,
        monthLeft: usage.suggestsMonthLeft,
        monthLimit: usage.suggestsMonthLimit,
      });
    }
    const out = await aiAnalysisService.generateSuggestion({ question, thesis, heading, goal, before: text });
    // An empty suggestion is not counted: the student got nothing.
    const spent = out ? 1 : 0;
    if (out) record(req.user.id, SUGGEST_MODE, 'suggest');
    res.json({
      success: true,
      data: {
        text: out,
        left: Math.max(0, usage.suggestsLeft - spent),
        limit: limits.suggests,
        monthLeft: usage.suggestsMonthLeft == null ? null : Math.max(0, usage.suggestsMonthLeft - spent),
        monthLimit: usage.suggestsMonthLimit,
        paid: isPaid(req),
      },
    });
  } catch (error) {
    console.error('writing suggest error:', error?.message || error);
    // Suggestions are a nicety: a failure is silent in the editor.
    res.status(500).json({ success: false, message: 'No suggestion right now.' });
  }
});

// @route   POST /api/writing/sources
// @desc    Real published sources for a sentence that needs evidence (from Crossref; nothing is generated)
router.post('/sources', authenticateToken, async (req, res) => {
  try {
    if (!isPaid(req)) return lockedResponse(res, 'sources');
    const { claim, question, thesis, query } = req.body || {};
    const typed = typeof query === 'string' ? query.trim().slice(0, 200) : '';
    const sentence = typeof claim === 'string' ? claim.trim().slice(0, 900) : '';
    const q = typeof question === 'string' ? question.trim().slice(0, 600) : '';
    if (!typed && sentence.length < 12 && q.length < 12) {
      return res.status(400).json({ success: false, message: 'Select the sentence that needs a source, or type what to search for.' });
    }
    const usage = await usageFor(req);
    if (usage.helpsLeft <= 0) {
      return res.status(429).json({ success: false, message: limitMessage(usage, 'helps'), upgrade: !usage.paid, usage });
    }
    // The student's own search words are used as typed; otherwise the model writes the search, and only the search.
    const queries = typed ? [typed] : await aiAnalysisService.sourceQueries({ claim: sentence, question: q, thesis });
    const candidates = await searchSources(queries, { limit: 16 });
    // Search words the student typed are trusted as they are; an automatic search is filtered for relevance.
    const sources = typed ? candidates.slice(0, 6) : await aiAnalysisService.pickSources({ claim: sentence, question: q, candidates, limit: 6 });
    record(req.user.id, HELP_MODE, 'sources');
    res.json({ success: true, data: { sources, queries, usage: { ...usage, helpsUsed: usage.helpsUsed + 1, helpsLeft: usage.helpsLeft - 1 } } });
  } catch (error) {
    console.error('writing sources error:', error?.message || error);
    res.status(502).json({ success: false, message: error.message || 'Could not search for sources. Try again.' });
  }
});

module.exports = router;
