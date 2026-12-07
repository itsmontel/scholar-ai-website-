/**
 * The strip above the landing header for visitors who are not signed in.
 * Leads with what costs nothing to start: an account, essay outlines, and a
 * free first quarter of every study pack and essay report, with no card. (The 7-day trial, which does take
 * a card, is offered inside the app, never promised here.)
 */
export default function FreeToStartBanner({ onStart }: { onStart: () => void }) {
  return (
    <div
      role="region"
      aria-label="Free to start"
      className="relative border-b-2 border-[#D4A300] bg-[#FFC800]"
      style={{ fontFamily: '"Nunito", system-ui, sans-serif' }}
    >
      <div className="mx-auto flex max-w-7xl items-center justify-center gap-2.5 px-3 py-2 sm:gap-3 sm:px-6 sm:py-2.5 lg:px-8">
        <span className="hidden shrink-0 items-center rounded-lg bg-[#3C3C3C] px-2 py-0.5 text-[11px] font-black uppercase tracking-[0.12em] text-[#FFC800] sm:inline-flex">
          Free
        </span>
        <p className="m-0 min-w-0 text-center text-[13px] font-extrabold leading-snug text-[#3C3C3C] sm:text-left sm:text-[14.5px]">
          <span className="font-black">No card. No payment.</span>
          <span className="hidden xl:inline"> Make study packs from your notes, plan your essays and get feedback on your writing. Free to start.</span>
          <span className="hidden md:inline xl:hidden"> Study packs, essay outlines and essay feedback. Free to start.</span>
          <span className="md:hidden"> Study packs and essay help, free to start.</span>
        </p>
        <button
          type="button"
          onClick={onStart}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl border-2 border-b-[3px] border-[#1A1A1A] bg-[#3C3C3C] px-3 py-1 text-[12.5px] font-black text-[#FFC800] transition-all hover:bg-[#2A2A2A] active:translate-y-px active:border-b-2 sm:text-[13.5px]"
        >
          Start free
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </button>
      </div>
    </div>
  );
}
