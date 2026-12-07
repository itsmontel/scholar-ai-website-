import { useEffect, useState } from 'react';
import { STANDARD_MONTHLY_PRICE, TRIAL_CREDITS, TRIAL_DAYS, TRIAL_PRICE } from '../config/pricing';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

/** One lookup per page load: GET /subscriptions/trial-eligibility. */
let cached: boolean | null = null;
let inflight: Promise<boolean> | null = null;

function fetchEligibility(): Promise<boolean> {
  if (cached != null) return Promise.resolve(cached);
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const token = localStorage.getItem('authToken');
      if (!token) return false;
      const res = await fetch(`${API_URL}/subscriptions/trial-eligibility`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return false;
      const data = await res.json();
      return data?.trialEligible === true;
    } catch {
      return false;
    }
  })().then((v) => {
    cached = v;
    inflight = null;
    return v;
  });
  return inflight;
}

/** "December 14": the day a trial started now would end. */
export function trialEndLabel(days: number = TRIAL_DAYS, now: number = Date.now()): string {
  return new Date(now + days * 86_400_000).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
}

export interface TrialOffer {
  /** null while loading. Treated as eligible: the server decides at checkout. */
  eligible: boolean | null;
  /** True when the upgrade buttons should sell the free trial. */
  trial: boolean;
  days: number;
  credits: number;
  endsOn: string;
  /** Button label for the main unlock action. */
  cta: string;
  /** One line of honest fine print under that button. */
  fine: string;
}

/**
 * Whether this account can start the free trial (one per inbox, never
 * after a past subscription), and the words every unlock button uses.
 */
export function useTrialOffer(): TrialOffer {
  const [eligible, setEligible] = useState<boolean | null>(cached);
  useEffect(() => {
    if (TRIAL_DAYS <= 0) return;
    let live = true;
    void fetchEligibility().then((v) => { if (live) setEligible(v); });
    return () => { live = false; };
  }, []);
  const trial = TRIAL_DAYS > 0 && eligible !== false;
  const monthly = `$${STANDARD_MONTHLY_PRICE.pro}/mo`;
  return {
    eligible,
    trial,
    days: TRIAL_DAYS,
    credits: TRIAL_CREDITS,
    endsOn: trialEndLabel(),
    cta: trial ? `Start my free ${TRIAL_DAYS}-day trial` : 'Unlock with Pro',
    fine: trial
      ? `${TRIAL_PRICE > 0 ? `$${TRIAL_PRICE}` : '$0'} today · then ${monthly} · cancel anytime`
      : `${monthly} · cancel anytime`,
  };
}
