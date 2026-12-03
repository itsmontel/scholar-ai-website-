/**
 * The NEWCUSTOMER 50%-off-first-month offer runs until WELCOME_PROMO_ENDS_AT.
 * After that the code is not applied at checkout and emails stop mentioning it.
 * Keep it in step with VITE_PROMO_ENDS_AT on the frontend. A missing or
 * unreadable date means the offer has no end.
 * Default: Sunday 6 December 2026, 11:59 pm Pacific.
 */
const WELCOME_PROMO_ENDS_AT = process.env.WELCOME_PROMO_ENDS_AT || '2026-12-07T07:59:59Z';

function welcomePromoLive(now = Date.now()) {
  const end = Date.parse(WELCOME_PROMO_ENDS_AT);
  return !Number.isFinite(end) || now <= end;
}

module.exports = { WELCOME_PROMO_ENDS_AT, welcomePromoLive };
