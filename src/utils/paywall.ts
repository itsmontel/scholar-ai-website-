/**
 * Open the soft paywall (SoftPaywall modal in CompleteAcademicAIApp)
 * from any upgrade-intent CTA — locked-content clicks, "Upgrade to Pro"
 * buttons, limit-hit banners.
 *
 * Uses force=true because these are explicit user actions at peak
 * motivation: they must bypass the session-dismissal flag and the
 * weekly cooldown that only exist to stop unprompted nags.
 *
 * The paywall shows the NEWCUSTOMER first-month price ($9.99 Pro /
 * $19.99 Premium) for eligible new customers and starts Stripe
 * checkout directly — a much shorter path than bouncing the user out
 * to the pricing page.
 */
export function openUpgradePaywall(trigger: string, context?: { essayUnlock?: EssayUnlockSummary }) {
  window.dispatchEvent(
    new CustomEvent('writescholar-open-paywall', {
      detail: { force: true, trigger, ...(context?.essayUnlock ? { essayUnlock: context.essayUnlock } : {}) },
    })
  );
}

/** What a free essay preview is holding back, so the paywall can name it. */
export interface EssayUnlockSummary {
  /**
   * True when the numbers count what is locked on a free report: `notes`
   * comments, `sections` rubric section scores and `fixes` top fixes the
   * student has not seen. Otherwise they count what the report holds.
   */
  locked?: boolean;
  /** The grade and score are held back too. */
  gradeLocked?: boolean;
  notes: number;
  /** Serious concerns among the locked comments. */
  concerns?: number;
  /** "Needs work" comments among the locked comments. */
  improve?: number;
  sections: number;
  fixes: number;
  grade?: string | null;
}
