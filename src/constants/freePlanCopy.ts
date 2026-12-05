/**
 * Canonical copy for the Free plan.
 * Import from here anywhere pricing, billing, account, or marketing
 * surfaces describe what free users get. Keeps messaging aligned with
 * the actual product gates.
 *
 * ─── IMPORTANT: read before editing ───────────────────────────────────
 * Free: 4 credits a month, no card. An essay grade costs 2 credits and a
 * study pack costs 1. A free essay grade is a taste (since 2026-12-05): the
 * estimated grade, the /100 score, the score of the strongest and weakest
 * rubric section and up to 3 comments in full. Every other comment, section
 * score and the top fixes are locked; the essay shows where the locked
 * comments sit (cut on the server in
 * backend/src/services/analysisRedaction.js). Do not promise "every rubric
 * score", "every comment" or a complete first report anywhere. Free study packs are
 * complete (lesson, flashcards, quiz, crossword and games) and are kept
 * for 30 days. Rewrites, one-click fixes, the professor's rubric check,
 * and citation searches are Pro. Export (Word, PDF) and every citation style in the editor are free. The essay writer (outlines,
 * paragraph starters, paragraph checks, rewrites) is free and capped:
 * 2 outlines and 10 writing helps a month free, 100 and 500 on Pro, 250 and 1,000 on Premium.
 * Anyone can buy a credit top-up (TOPUP_PACKS in src/config/pricing.ts).
 * Pro: $19.99/mo for 99 credits, first month $9.99 for new subscribers.
 * Premium: $39.99/mo for 199 credits, first month $19.99.
 * Unused paid credits roll over, up to 499. The writing editor and the
 * standalone utilities stay free.
 * See src/config/pricing.ts and backend/src/services/creditService.js.
 */

/** One-line summary for account headers, chips, etc. */
export const FREE_PLAN_SUMMARY_SHORT =
  '4 free credits a month: 2 essay grades or 4 study packs';

/** Subtitle under pricing / billing Free cards */
export const FREE_PLAN_DESCRIPTION =
  '4 free credits a month for study packs and essay grades. An essay grade shows your grade, your score and a sample of the comments. No card.';

/** Reusable upgrade line. Use this wherever a CTA needs a friction note. */
export const TRIAL_CTA_FOOTNOTE =
  'First month $9.99, then $19.99/mo · Cancel anytime';

/** Slightly longer version where there is room for the honest detail. */
export const TRIAL_CTA_FOOTNOTE_LONG =
  'Pro is $9.99 for your first month, then $19.99 a month, for 99 credits, every comment on your essay, every rewrite and one-click fixes. Unused credits roll over. Cancel anytime.';

/** Bullet list for pricing cards, billing plan picker, landing pricing grid */
export const FREE_PLAN_FEATURE_BULLETS = [
  '4 credits a month: an essay grade costs 2, a study pack 1',
  'Essay writer: 2 outlines and 10 writing helps a month',
  'Word and PDF export, and citations in all six styles',
  'Full study packs: flashcards, quiz, crossword and games',
  'Essay grades: your grade, your score out of 100 and a sample of the comments',
  'Free study utilities (word counter, GPA, Pomodoro and more)',
] as const;

/** Shorter bullets where space is tight (billing sidebar) */
export const FREE_PLAN_FEATURE_BULLETS_COMPACT = [
  '4 credits a month',
  'Essay writer with outlines',
  'Full study packs and games',
  'Essay grade, score and sample comments',
  'Free study utilities',
] as const;

/** “What you don’t get” row on the pricing page Free card */
export const FREE_PLAN_LIMITATIONS = [
  'Every comment, section score and top fix on your essays (Pro)',
  'Rewrites and one-click fixes (Pro)',
  'More than 4 credits a month (Pro)',
  'Citation searches and the rubric check (Pro)',
] as const;

/** FAQ / long-form answer */
export const FREE_PLAN_FAQ_ANSWER =
  'Yes. A free account gets 4 credits a month with no card, a study pack costs 1 credit and an essay grade costs 2. Study packs are complete: a lesson, flashcards, a quiz, a crossword and games. A free essay grade shows the estimated grade, the score out of 100, your strongest and weakest rubric section and a sample of the comments on your essay, and marks where the rest of the comments are. Pro is $9.99 for your first month, then $19.99 a month, and adds every comment on every essay, every section score, your top fixes, the rewrites and one-click fixes, the check against your professor’s rubric and citation searches, with 99 credits a month that roll over up to 499. Cancel anytime.';

/** Legal / Terms of Service single bullet */
export const FREE_PLAN_TERMS_BULLET =
  '4 credits per calendar month, where an essay analysis (200 to 10,000 words) uses 2 credits and a study pack uses 1; an essay analysis returns the estimated grade, the score, two rubric section scores and a sample of the comments; the remaining comments and section scores, the top fixes, rewrites, one-click revisions, rubric alignment and citation searches require a paid plan; study packs are kept for 30 days; the essay writer allows 2 outlines and 10 writing helps per month; 3 documents per month; 5,000 words/month for the Paper Summarizer; 2MB total document library storage';

/** Account page “What’s included” bullets */
export const FREE_PLAN_ACCOUNT_BULLETS = [
  '4 credits a month for study packs and essay grades',
  'Full study packs, kept for 30 days',
  'Essay grade, score and sample comments',
  'Essays from 200 to 10,000 words',
  '3 documents per month',
  'Writing editor with no word limit',
  '5,000 Paper Summarizer words per month',
  '2MB document library storage',
] as const;

/** Study-pack-specific one-liner */
export const FREE_PLAN_STUDY_PACK_LINE =
  '4 free credits a month · 1 credit per pack';

/** Analysis-specific one-liner */
export const FREE_PLAN_ANALYSIS_LINE =
  '4 free credits a month · 2 credits per essay grade';

/** Citations-specific one-liner */
export const FREE_PLAN_CITATIONS_LINE =
  'Citation searches are part of Pro · 1 credit per search';

/** Landing CTA footnote */
export const FREE_PLAN_LANDING_CTA =
  'Free to try · No card · 4 credits a month';

/** Landing FAQ: analysis timing */
export const FREE_PLAN_FAQ_ANALYSIS_TIMING =
  'Usually about a minute. Paste your essay and you get an estimated grade, a score out of 100 and comments on your own sentences. A free grade shows your grade, your score, your strongest and weakest rubric section and a sample of the comments, and Pro opens every comment, every section score, the rewrites and one-click fixes.';

/** Landing FAQ: study tools */
export const FREE_PLAN_FAQ_STUDY_TOOLS =
  'Yes. Type an exam topic or add your notes and Study Pack builds a lesson, flashcards, a quiz, a crossword and arcade games. Free accounts get 4 credits a month and each pack costs 1. Simpler utilities like the Pomodoro timer and GPA calculator stay free with no account.';

/** Landing FAQ: Free vs Pro vs Premium */
export const FREE_PLAN_FAQ_PLAN_COMPARE =
  'Free: 4 credits a month for study packs and essay grades, with full study packs, essay grades with your score and a sample of the comments, the essay writer with Word and PDF export and all six citation styles, and the standalone utilities. Pro: $9.99 for your first month, then $19.99/mo, for 99 credits a month, every comment and section score on every essay, every rewrite and one-click fix, the rubric check and uploads up to 100MB. Premium: $19.99 for your first month, then $39.99/mo, for 199 credits a month, unlimited research-paper summarising, and 1GB of library storage. An essay grade costs 2 credits, a study pack or citation search costs 1, and unused credits roll over every month, up to 499.';
