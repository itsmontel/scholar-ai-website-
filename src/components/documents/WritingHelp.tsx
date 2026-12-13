import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { BTN_GREEN, BTN_WHITE, FONT } from '../landing/webStyle';
import { trackEvent } from '../../utils/analytics';
import {
  CHECK_MAX_WORDS,
  CHECK_MIN_WORDS,
  WritingError,
  countWords,
  requestWritingHelp,
  type CheckHelp,
  type EssayPlan,
  type RewriteHelp,
  type WritingUsage,
} from '../../utils/essayPlan';
import { LockIcon } from '../common/FreePreviewDivider';

/**
 * Help while writing, in two parts:
 *
 *  - CheckCard shows what a paragraph check found, and can rewrite the one
 *    sentence each fix is about. The coach card and the outline beside the
 *    draft (EssayCoach.tsx) both use it.
 *  - SelectionHelp appears over any selected passage. It offers a clearer,
 *    shorter or more formal version, the sentence that could come next, a
 *    fuller version, a counter-argument to answer, and real sources for it.
 *
 * Nothing is put into the essay unless the student chooses it.
 */

export interface SectionState {
  /** Position of the heading node, or -1 when the heading is no longer in the draft. */
  headingPos: number;
  /** Where the section's content ends (start of the next heading, or the end of the draft). */
  end: number;
  /** Position of a trailing empty paragraph to write into, or -1. */
  emptyParaPos: number;
  words: number;
}

/** Words a paragraph needs before help changes from "how to open it" to "what to write next". */
export const STARTED_WORDS = 8;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Match each planned heading to its heading in the draft, in order, and measure what is under it. */
export function readSections(editor: Editor, plan: EssayPlan): SectionState[] {
  const blocks: { pos: number; size: number; heading: boolean; text: string }[] = [];
  editor.state.doc.forEach((node, pos) => {
    blocks.push({ pos, size: node.nodeSize, heading: node.type.name === 'heading', text: node.textContent });
  });
  const docEnd = editor.state.doc.content.size;
  const found: number[] = [];
  let cursor = 0;
  for (const s of plan.sections) {
    let at = -1;
    for (let i = cursor; i < blocks.length; i++) {
      if (blocks[i].heading && norm(blocks[i].text) === norm(s.heading)) { at = i; break; }
    }
    found.push(at);
    if (at !== -1) cursor = at + 1;
  }
  return plan.sections.map((_, n) => {
    const at = found[n];
    if (at === -1) return { headingPos: -1, end: docEnd, emptyParaPos: -1, words: 0 };
    const nextAt = found.slice(n + 1).find((x) => x !== -1) ?? -1;
    const stop = nextAt === -1 ? blocks.length : nextAt;
    let words = 0;
    for (let i = at + 1; i < stop; i++) words += countWords(blocks[i].text);
    const last = blocks[stop - 1];
    const emptyParaPos = stop - 1 > at && !last.heading && last.text.trim() === '' ? last.pos : -1;
    return { headingPos: blocks[at].pos, end: nextAt === -1 ? docEnd : blocks[nextAt].pos, emptyParaPos, words };
  });
}

export const spinner = (
  <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden>
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity={0.3} strokeWidth={3} />
    <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" strokeWidth={3} strokeLinecap="round" />
  </svg>
);
export const tick = (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12l5 5L20 7" /></svg>
);

export function LimitNote({ error, onUpgrade, source }: { error: { message: string; upgrade: boolean }; onUpgrade: (source?: string) => void; source: string }) {
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-2xl border-2 border-[#F87171] bg-[#FEE2E2] p-3 text-[14px] font-extrabold leading-[1.4] text-[#991B1B]">
      {error.message}
      {error.upgrade && (
        <button type="button" onClick={() => onUpgrade(source)} className={`${BTN_GREEN} min-h-[44px] self-start rounded-xl px-4 text-[14.5px]`}>See Pro</button>
      )}
    </div>
  );
}

export const VERDICT: Record<CheckHelp['verdict'], { label: string; tone: string }> = {
  on_track: { label: 'On track', tone: 'bg-[#E6F9D2] text-[#14532D]' },
  nearly: { label: 'Nearly there', tone: 'bg-[#FFF1C2] text-[#6B4E00]' },
  needs_work: { label: 'Needs work', tone: 'bg-[#FFE4D6] text-[#9A3412]' },
};

/* ── Finding a check's quote in the essay ───────────────────────── */
interface Spot {
  /** The quoted words. */
  from: number;
  to: number;
  /** The whole sentence around them, which "Fix it for me" rewrites. */
  sentFrom: number;
  sentTo: number;
  sentence: string;
}

const SENT_START = /[.!?]["'”’)\]]*\s+/g;
const SENT_END = /[.!?]["'”’)\]]*(?=\s|$)/g;

/**
 * Where a quoted phrase is in the essay, and the sentence around it. When it
 * appears more than once, the copy nearest `near` wins. Spaces are compared
 * loosely and case is ignored, so a quote still matches after small edits
 * elsewhere in the sentence.
 */
function locate(editor: Editor, quote: string, near: number): Spot | null {
  const want = quote.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!want) return null;
  let best: Spot | null = null;
  let bestDist = Infinity;
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '';
    const at: number[] = [];
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        for (let i = 0; i < child.text.length; i++) { text += child.text[i]; at.push(pos + 1 + offset + i); }
      } else {
        text += '￼';
        at.push(pos + 1 + offset);
      }
    });
    // A copy of the text with runs of spaces collapsed, mapped back to the real characters.
    let flat = '';
    const back: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const c = /\s/.test(text[i]) ? ' ' : text[i];
      if (c === ' ' && flat.endsWith(' ')) continue;
      flat += c;
      back.push(i);
    }
    const hay = flat.toLowerCase();
    for (let i = hay.indexOf(want); i !== -1; i = hay.indexOf(want, i + 1)) {
      const a = back[i];
      const b = back[i + want.length - 1] + 1;
      let s0 = 0;
      SENT_START.lastIndex = 0;
      for (let m = SENT_START.exec(text); m && m.index + m[0].length <= a; m = SENT_START.exec(text)) s0 = m.index + m[0].length;
      let e = text.length;
      SENT_END.lastIndex = Math.max(0, b - 1);
      const m = SENT_END.exec(text);
      if (m) e = m.index + m[0].length;
      // A "sentence" with no full stop for hundreds of words is a run-on: rewrite only the quote.
      if (countWords(text.slice(s0, e)) > 120) { s0 = a; e = b; }
      const spot: Spot = { from: at[a], to: at[b - 1] + 1, sentFrom: at[s0], sentTo: at[e - 1] + 1, sentence: text.slice(s0, e) };
      const dist = Math.abs(spot.from - near);
      if (dist < bestDist) { best = spot; bestDist = dist; }
    }
    return false;
  });
  return best;
}

type FixState = { status: 'idle' | 'busy' | 'preview' | 'done'; replacement?: string; why?: string; spot?: Spot; note?: string };

const eye = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
);
const wand = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 4V2M15 10V8M11 6h2M17 6h2M3 21l9-9" /><path d="M12.2 6.2l1.4-1.4M17.8 6.2l-1.4-1.4" /></svg>
);

/**
 * Feedback on a paragraph: what works and what to fix next, no grade. Each fix
 * that names a sentence can show it in the essay and offer a rewrite of just
 * that sentence, which goes in only if the student chooses it.
 */
export function CheckCard({
  editor,
  data,
  near,
  plan,
  busy,
  onAgain,
  onClose,
  onUpgrade,
  onUsage,
  bare = false,
}: {
  editor: Editor;
  data: CheckHelp;
  /** Inside a pop-up that already has its own frame: no border of its own. */
  bare?: boolean;
  /** Where the checked text starts, so a quote that appears twice is found in the right place. */
  near: number;
  plan: EssayPlan | null;
  busy: boolean;
  onAgain: () => void;
  onClose: () => void;
  onUpgrade: (source?: string) => void;
  onUsage?: (u: WritingUsage) => void;
}) {
  const v = VERDICT[data.verdict];
  const [fixes, setFixes] = useState<Record<number, FixState>>({});
  const [error, setError] = useState<{ message: string; upgrade: boolean } | null>(null);
  const uid = useId();
  useEffect(() => { setFixes({}); setError(null); }, [data]);

  const patch = (n: number, next: Partial<FixState>) => setFixes((all) => ({ ...all, [n]: { ...(all[n] ?? { status: 'idle' }), ...next } }));
  const done = Object.values(fixes).filter((f) => f.status === 'done').length;
  const working = Object.values(fixes).some((f) => f.status === 'busy');
  const gone = 'That sentence has changed since the check. Check again to get fresh notes.';

  const showMe = (n: number, quote: string) => {
    const spot = locate(editor, quote, near);
    if (!spot) { patch(n, { note: gone }); return; }
    patch(n, { note: undefined });
    editor.chain().focus().setTextSelection({ from: spot.from, to: spot.to }).scrollIntoView().run();
    trackEvent('tool_next_step', { tool: 'writing_help', from: 'check_show_me' });
  };

  const fixIt = async (n: number, f: CheckHelp['fixes'][number]) => {
    if (working || !f.quote) return;
    const spot = locate(editor, f.quote, near);
    if (!spot) { patch(n, { note: gone }); return; }
    patch(n, { status: 'busy', note: undefined });
    setError(null);
    try {
      const doc = editor.getText();
      const at = Math.max(0, doc.indexOf(spot.sentence.slice(0, 60)) - 1200);
      const res = await requestWritingHelp({
        kind: 'fix',
        question: plan?.question,
        thesis: plan?.thesis,
        selection: spot.sentence,
        instruction: `${f.issue} ${f.how}`,
        context: doc.slice(at, at + 3000),
      });
      if (res.kind !== 'fix') throw new WritingError('No suggestion came back. Try again.');
      patch(n, { status: 'preview', replacement: res.replacement, why: res.why, spot });
      // Bring the suggestion and its buttons into view inside a scrolling card.
      window.setTimeout(() => document.getElementById(`${uid}-preview-${n}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
      if (res.usage) onUsage?.(res.usage);
      trackEvent('tool_next_step', { tool: 'writing_help', from: 'check_fix_for_me' });
    } catch (e) {
      const err = e instanceof WritingError ? e : new WritingError('Could not get a suggestion. Try again.');
      patch(n, { status: 'idle' });
      setError({ message: err.message, upgrade: err.upgrade });
    }
  };

  const useFix = (n: number) => {
    const st = fixes[n];
    if (!st?.spot || !st.replacement) return;
    let { sentFrom, sentTo } = st.spot;
    const size = editor.state.doc.content.size;
    // The essay may have moved on since the suggestion; find the sentence again if so.
    if (sentTo > size || editor.state.doc.textBetween(sentFrom, sentTo, ' ') !== st.spot.sentence) {
      const again = locate(editor, st.spot.sentence, near);
      if (!again || again.to - again.from < st.spot.sentence.replace(/\s+/g, ' ').trim().length - 2) { patch(n, { status: 'idle', note: gone }); return; }
      sentFrom = again.from;
      sentTo = again.to;
    }
    editor.chain().focus().insertContentAt({ from: sentFrom, to: sentTo }, st.replacement).run();
    patch(n, { status: 'done' });
    trackEvent('tool_next_step', { tool: 'writing_help', from: 'check_fix_applied' });
  };

  return (
    <div aria-live="polite" className={`ws-rise flex flex-col gap-3 ${bare ? '' : 'rounded-xl border border-[#E4D4F8] bg-white p-3 dark:border-stone-700 dark:bg-stone-900'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-black uppercase tracking-[0.08em] ${v.tone}`}>{v.label}</span>
        {done > 0 && (
          <span className="ws-rise inline-flex items-center gap-1 rounded-full bg-[#E6F9D2] px-2.5 py-0.5 text-[12px] font-black text-[#2F6B00]">{tick} {done} of {data.fixes.length} fixed</span>
        )}
      </div>
      {data.summary && <p className="m-0 text-[14.5px] font-extrabold leading-[1.45] text-stone-900 dark:text-stone-50">{data.summary}</p>}
      {data.working && (
        <p className="m-0 text-[14px] font-bold leading-[1.45] text-stone-700 dark:text-stone-200"><span className="font-black text-[#2F6B00] dark:text-[#8FE04A]">What works:</span> {data.working}</p>
      )}
      {data.fixes.length > 0 && (
        <>
          <p className="m-0 text-[11.5px] font-black uppercase tracking-[0.12em] text-[#7733B5] dark:text-[#C9A0F0]">Fix next</p>
          <ol className="m-0 flex list-none flex-col gap-3 p-0">
            {data.fixes.map((f, n) => {
              const st = fixes[n] ?? { status: 'idle' as const };
              const isDone = st.status === 'done';
              return (
                <li key={`${n}-${f.issue}`} className="flex gap-2.5">
                  <span aria-hidden className={`mt-0.5 inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full text-[12.5px] font-black ${isDone ? 'bg-[#58CC02] text-white' : 'bg-[#F3EAFF] text-[#7733B5] dark:bg-stone-800 dark:text-[#C9A0F0]'}`}>{isDone ? <span className="ws-tick">{tick}</span> : n + 1}</span>
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <p className={`m-0 text-[14px] leading-[1.45] ${isDone ? 'text-stone-500 dark:text-stone-400' : 'text-stone-700 dark:text-stone-200'}`}>
                      <span className={`font-black ${isDone ? 'text-stone-500 line-through decoration-2 dark:text-stone-400' : 'text-stone-900 dark:text-stone-50'}`}>{f.issue}</span>{' '}
                      {!isDone && <span className="font-bold">{f.how}</span>}
                      {isDone && <span className="font-extrabold text-[#2F6B00] dark:text-[#8FE04A]">Fixed in your essay.</span>}
                    </p>

                    {f.quote && !isDone && st.status !== 'preview' && (
                      <>
                        <p className="m-0 rounded-lg bg-[#F7F1FF] px-2.5 py-1.5 text-[13.5px] font-bold italic leading-[1.45] text-[#5B2491] dark:bg-stone-800 dark:text-[#C9A0F0]">&ldquo;{f.quote}&rdquo;</p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <button type="button" onClick={() => showMe(n, f.quote!)} className="inline-flex min-h-[44px] items-center gap-1.5 text-[14px] font-black text-[#7733B5] underline-offset-2 hover:underline dark:text-[#C9A0F0]">{eye} Show me</button>
                          <button type="button" disabled={working} onClick={() => void fixIt(n, f)} className={`${BTN_WHITE} min-h-[44px] rounded-xl px-3.5 text-[14px]`}>
                            {st.status === 'busy' ? <>{spinner} Rewriting…</> : <>{wand} Fix it for me</>}
                          </button>
                        </div>
                      </>
                    )}

                    {st.status === 'preview' && st.replacement && (
                      <div id={`${uid}-preview-${n}`} className="ws-rise flex flex-col gap-2 rounded-xl border border-[#BFE89A] bg-[#F4FCEB] p-2.5 dark:border-[#3F6B1C] dark:bg-[#1F2E14]">
                        <p className="m-0 text-[11.5px] font-black uppercase tracking-[0.12em] text-[#2F6B00] dark:text-[#8FE04A]">Suggested sentence</p>
                        <p className="m-0 text-[14.5px] font-extrabold leading-[1.5] text-stone-900 dark:text-stone-50">{st.replacement}</p>
                        {st.why && <p className="m-0 text-[13px] font-bold leading-[1.45] text-stone-600 dark:text-stone-300"><span className="font-black text-stone-900 dark:text-stone-50">Why:</span> {st.why}</p>}
                        {/\[[^\]]+\]/.test(st.replacement) && (
                          <p className="m-0 text-[13px] font-extrabold leading-[1.4] text-[#9A3412] dark:text-[#FDBA74]">Fill in the part in [brackets] with your own evidence.</p>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button type="button" onClick={() => useFix(n)} className={`${BTN_GREEN} min-h-[44px] flex-[1_1_110px] rounded-xl px-3.5 text-[14.5px]`}>Use this</button>
                          <button type="button" onClick={() => patch(n, { status: 'idle' })} className={`${BTN_WHITE} min-h-[44px] flex-[1_1_110px] rounded-xl px-3.5 text-[14.5px]`}>Keep mine</button>
                        </div>
                      </div>
                    )}

                    {st.note && <p role="status" className="m-0 text-[13px] font-extrabold leading-[1.4] text-[#9A3412] dark:text-[#FDBA74]">{st.note}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
      {error && <LimitNote error={error} onUpgrade={onUpgrade} source="writing_help_limit" />}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || working} onClick={onAgain} className={`${BTN_WHITE} min-h-[44px] rounded-xl px-3.5 text-[14px]`}>{busy ? <>{spinner} Reading…</> : done > 0 ? 'Check it again' : 'Check again'}</button>
        <button type="button" onClick={onClose} className="min-h-[44px] px-2 text-[14px] font-black text-stone-600 underline dark:text-stone-300">Close</button>
      </div>
    </div>
  );
}

/* ── Help with a selected passage ───────────────────────────────── */
type Kind = 'clearer' | 'shorter' | 'formal' | 'continue' | 'expand' | 'counter';
const KINDS: Kind[] = ['clearer', 'shorter', 'formal', 'continue', 'expand', 'counter'];
/** Free on every plan. The rest come with a paid plan or the free trial. */
const FREE_KINDS: Kind[] = ['clearer', 'shorter', 'formal'];
const KIND_SHORT: Record<Kind, string> = { clearer: 'Clearer', shorter: 'Shorter', formal: 'More formal', continue: 'Continue', expand: 'Expand', counter: 'Counter-argument' };
const RESULT_TITLE: Record<Kind | 'fix', string> = {
  clearer: 'A clearer version',
  shorter: 'A shorter version',
  formal: 'A more formal version',
  fix: 'A suggested sentence',
  continue: 'A sentence that could come next',
  expand: 'A fuller version',
  counter: 'A counter-argument to answer',
};
const POPOVER_WIDTH = 400;
const CHECK_WIDTH = 440;

interface Sel {
  from: number;
  to: number;
  /** The selected paragraphs' text (headings left out), joined by blank lines. */
  text: string;
  top: number;
  bottom: number;
  centre: number;
  /** One paragraph of 3 to 250 words: the rewrites apply. */
  canRewrite: boolean;
  /** 40 to 900 words of paragraph text: it can be checked. */
  canCheck: boolean;
}

/** The outline part a position falls in, for the check's "what it should do". */
function sectionAt(editor: Editor, plan: EssayPlan, pos: number) {
  const live = readSections(editor, plan);
  for (let i = 0; i < live.length; i++) {
    if (live[i].headingPos !== -1 && pos > live[i].headingPos && pos <= live[i].end) return plan.sections[i];
  }
  return null;
}

export function SelectionHelp({
  editor,
  plan,
  onUpgrade,
  paid = null,
  onFindSource,
}: {
  editor: Editor | null;
  plan: EssayPlan | null;
  onUpgrade: (source?: string) => void;
  /** false on the free plan: the newer tools show a lock and open the offer. */
  paid?: boolean | null;
  /** Open the sources panel for the selected words. */
  onFindSource?: (claim: string) => void;
}) {
  const [sel, setSel] = useState<Sel | null>(null);
  const [busy, setBusy] = useState<Kind | 'check' | null>(null);
  const [result, setResult] = useState<{ sel: Sel; data: RewriteHelp } | null>(null);
  const [check, setCheck] = useState<{ sel: Sel; data: CheckHelp } | null>(null);
  const [error, setError] = useState<{ message: string; upgrade: boolean } | null>(null);
  const holdRef = useRef(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  /** The checked range, kept in step with edits so "Check again" reads the same paragraphs. */
  const rangeRef = useRef<{ from: number; to: number } | null>(null);

  const measure = useCallback((): Sel | null => {
    if (!editor || editor.isDestroyed) return null;
    const selection = editor.state.selection;
    if (selection.empty) return null;
    // Each block the selection touches. A triple-click also reaches the start
    // of the next block, so empty overlaps are left out.
    const hits: { from: number; to: number; para: boolean }[] = [];
    editor.state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
      if (!node.isTextblock) return true;
      const a = Math.max(selection.from, pos + 1);
      const b = Math.min(selection.to, pos + node.nodeSize - 1);
      if (b > a) hits.push({ from: a, to: b, para: node.type.name === 'paragraph' });
      return false;
    });
    if (hits.length === 0) return null;
    const paras = hits.filter((h) => h.para);
    const text = paras.map((h) => editor.state.doc.textBetween(h.from, h.to, ' ').trim()).filter(Boolean).join('\n\n');
    const words = countWords(text);
    // A rewrite that spans headings or several blocks would flatten them, so it is one paragraph only.
    const canRewrite = hits.length === 1 && hits[0].para && words >= 3 && words <= 250;
    const canCheck = words >= CHECK_MIN_WORDS && words <= CHECK_MAX_WORDS;
    if (!canRewrite && !canCheck) return null;
    const from = hits[0].from;
    const to = hits[hits.length - 1].to;
    try {
      const a = editor.view.coordsAtPos(from);
      const b = editor.view.coordsAtPos(to);
      const top = Math.min(a.top, b.top);
      const bottom = Math.max(a.bottom, b.bottom);
      // Across several lines the bar centres on the editor column, not on the line ends.
      const box = editor.view.dom.getBoundingClientRect();
      const centre = a.top === b.top ? (Math.min(a.left, b.left) + Math.max(a.right, b.right)) / 2 : box.left + box.width / 2;
      return { from, to, text, top, bottom, centre, canRewrite, canCheck };
    } catch {
      return null;
    }
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const sync = () => { if (!holdRef.current) setSel(editor.isFocused ? measure() : null); };
    const onBlur = () => { window.setTimeout(() => { if (!holdRef.current && !editor.isFocused) setSel(null); }, 120); };
    const onTr = ({ transaction }: { transaction: { docChanged: boolean; mapping: { map: (pos: number, assoc?: number) => number } } }) => {
      if (!rangeRef.current || !transaction.docChanged) return;
      rangeRef.current = { from: transaction.mapping.map(rangeRef.current.from, -1), to: transaction.mapping.map(rangeRef.current.to, 1) };
    };
    editor.on('selectionUpdate', sync);
    editor.on('focus', sync);
    editor.on('blur', onBlur);
    editor.on('transaction', onTr);
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      editor.off('selectionUpdate', sync);
      editor.off('focus', sync);
      editor.off('blur', onBlur);
      editor.off('transaction', onTr);
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [editor, measure]);

  const close = useCallback(() => { holdRef.current = false; rangeRef.current = null; setResult(null); setCheck(null); setError(null); setBusy(null); }, []);

  // Escape or a click outside the card dismisses it.
  useEffect(() => {
    if (!result && !check && !error) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const onDown = (e: MouseEvent) => { if (cardRef.current && !cardRef.current.contains(e.target as Node)) close(); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, [result, check, error, close]);

  const ask = async (kind: Kind) => {
    if (!editor || !sel || busy) return;
    if (paid === false && !FREE_KINDS.includes(kind)) {
      trackEvent('upgrade_clicked', { source: `writer_${kind}` });
      onUpgrade(`writer_${kind}`);
      return;
    }
    const at = sel;
    holdRef.current = true;
    setBusy(kind);
    setError(null);
    try {
      const doc = editor.getText();
      const data = await requestWritingHelp({
        kind,
        question: plan?.question,
        thesis: plan?.thesis,
        selection: at.text,
        context: doc.length > 3000 ? doc.slice(Math.max(0, doc.indexOf(at.text.slice(0, 60)) - 1200)).slice(0, 3000) : doc,
      });
      if (data.kind === 'start' || data.kind === 'check' || data.kind === 'next' || data.kind === 'estimate') throw new WritingError('No suggestion came back. Try again.');
      setResult({ sel: at, data });
      trackEvent('tool_next_step', { tool: 'writing_help', from: kind });
    } catch (e) {
      const err = e instanceof WritingError ? e : new WritingError('Could not get a suggestion. Try again.');
      setResult(null);
      if (err.locked) { holdRef.current = false; onUpgrade(`writer_${kind}`); }
      else setError({ message: err.message, upgrade: err.upgrade });
    } finally {
      setBusy(null);
    }
  };

  /** Real sources for the selected words. The cursor moves to the end of them, where the citation will go. */
  const findSource = () => {
    if (!editor || !sel || !onFindSource) return;
    if (paid === false) { trackEvent('upgrade_clicked', { source: 'writer_sources' }); onUpgrade('writer_sources'); return; }
    const claim = sel.text.slice(0, 900);
    editor.chain().focus().setTextSelection(sel.to).run();
    onFindSource(claim);
  };

  /** Read the selected paragraphs the way the outline's "Check this paragraph" does. */
  const askCheck = async (at: Sel, again = false) => {
    if (!editor || busy) return;
    holdRef.current = true;
    setBusy('check');
    setError(null);
    try {
      const part = plan ? sectionAt(editor, plan, at.from) : null;
      const data = await requestWritingHelp({
        kind: 'check',
        question: plan?.question,
        thesis: plan?.thesis,
        heading: part?.heading,
        goal: part?.goal,
        selection: at.text,
      });
      if (data.kind !== 'check') throw new WritingError('No feedback came back. Try again.');
      rangeRef.current = { from: at.from, to: at.to };
      setCheck({ sel: at, data });
      trackEvent('tool_next_step', { tool: 'writing_help', from: again ? 'check_selection_again' : 'check_selection' });
    } catch (e) {
      const err = e instanceof WritingError ? e : new WritingError('Could not check this passage. Try again.');
      setError({ message: err.message, upgrade: err.upgrade });
      setCheck(null);
    } finally {
      setBusy(null);
    }
  };

  /** Check the same paragraphs again, as they read now. */
  const checkAgain = () => {
    if (!editor || !check) return;
    const r = rangeRef.current ?? { from: check.sel.from, to: check.sel.to };
    const size = editor.state.doc.content.size;
    const from = Math.max(1, Math.min(r.from, size));
    const to = Math.max(from, Math.min(r.to, size));
    const parts: string[] = [];
    editor.state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      if (node.type.name === 'paragraph') {
        const t = editor.state.doc.textBetween(Math.max(from, pos + 1), Math.min(to, pos + node.nodeSize - 1), ' ').trim();
        if (t) parts.push(t);
      }
      return false;
    });
    const text = parts.join('\n\n');
    const words = countWords(text);
    if (words < CHECK_MIN_WORDS) { setError({ message: `There are fewer than ${CHECK_MIN_WORDS} words left in this passage to check.`, upgrade: false }); return; }
    if (words > CHECK_MAX_WORDS) { setError({ message: `This passage is now over ${CHECK_MAX_WORDS} words. Select one or two paragraphs and check them.`, upgrade: false }); return; }
    void askCheck({ ...check.sel, from, to, text }, true);
  };

  const apply = () => {
    if (!editor || !result) return;
    const { from, to, text } = result.sel;
    const still = editor.state.doc.textBetween(from, Math.min(to, editor.state.doc.content.size), ' ').trim();
    if (still !== text) {
      setError({ message: 'That passage changed while you were reading. Select it again.', upgrade: false });
      setResult(null);
      return;
    }
    if (result.data.mode === 'after') editor.chain().focus().insertContentAt(to, ` ${result.data.replacement.trim()}`).run();
    else editor.chain().focus().insertContentAt({ from, to }, result.data.replacement).run();
    close();
  };

  const anchor = check?.sel ?? result?.sel ?? sel;
  const place = useMemo(() => {
    if (!anchor) return null;
    const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
    const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    const buttons = (anchor.canCheck ? 1 : 0) + (anchor.canRewrite ? KINDS.length : 0) + (onFindSource ? 1 : 0);
    const barW = Math.min(buttons === 1 ? 200 : buttons === 2 ? 330 : buttons >= 8 ? 860 : 770, vw - 16);
    // The buttons wrap onto more rows on a narrow screen.
    const rows = Math.max(1, Math.ceil((buttons * 106) / Math.max(200, barW - 12)));
    const barH = rows * 46 + 14;
    const cardW = Math.min(check ? CHECK_WIDTH : POPOVER_WIDTH, vw - 16);
    const cardH = check ? Math.min(560, vh * 0.75) : 320;
    const clampX = (w: number) => Math.max(8, Math.min(vw - w - 8, anchor.centre - w / 2));
    // The bar sits above the selection, or below it on touch screens (the
    // system menu is above) and when it would land on the formatting toolbar.
    const toolbarBottom = document.querySelector('[role="toolbar"][aria-label="Formatting"]')?.getBoundingClientRect().bottom ?? 70;
    // It also goes below when it would cover the coach card that sits above the paragraph.
    const coachBox = document.querySelector('.ws-coach-slot')?.getBoundingClientRect();
    const onCoach = !!coachBox && coachBox.height > 0 && anchor.top - barH < coachBox.bottom && anchor.top > coachBox.top;
    const barTop = coarse || onCoach || anchor.top - barH < toolbarBottom + 6 ? Math.min(anchor.bottom + 10, vh - barH - 8) : anchor.top - barH;
    const below = anchor.bottom + 12;
    const cardTop = below + cardH > vh ? Math.max(8, Math.min(anchor.top - 12 - cardH, vh - cardH - 8)) : below;
    return { bar: { top: barTop, left: clampX(barW), width: barW }, card: { top: cardTop, left: clampX(cardW), width: cardW, maxHeight: cardH } };
  }, [anchor, check, onFindSource]);

  if (!editor || !place) return null;

  if (check || result || error) {
    return (
      <div
        ref={cardRef}
        role="dialog"
        aria-label={check ? 'Notes on this passage' : result ? RESULT_TITLE[result.data.kind] : 'Writing help'}
        className="ws-rise fixed z-[70] flex flex-col gap-3 overflow-y-auto rounded-[22px] border border-[#E4D4F8] bg-white p-4 shadow-[0_30px_60px_-20px_rgba(42,21,64,0.55)] dark:border-stone-700 dark:bg-stone-900"
        style={{ ...FONT, top: place.card.top, left: place.card.left, width: place.card.width, maxHeight: place.card.maxHeight }}
      >
        {check ? (
          <>
            <div className="flex items-center gap-2.5">
              <img src="/icons/check-paragraph.webp" alt="" width={36} height={36} className="h-9 w-9 shrink-0 object-contain" />
              <h3 className="m-0 text-[18px] font-black text-stone-900 dark:text-stone-50">Notes on this passage</h3>
            </div>
            <CheckCard
              editor={editor}
              data={check.data}
              near={check.sel.from}
              plan={plan}
              busy={busy === 'check'}
              onAgain={checkAgain}
              onClose={close}
              onUpgrade={onUpgrade}
              bare
            />
            {error && <LimitNote error={error} onUpgrade={onUpgrade} source="writing_help_limit" />}
          </>
        ) : result ? (
          <>
            <h3 className="m-0 text-[18px] font-black text-stone-900 dark:text-stone-50">{RESULT_TITLE[result.data.kind]}</h3>
            <p className="m-0 rounded-2xl border border-[#BFE89A] bg-[#F4FCEB] p-3 text-[15.5px] font-extrabold leading-[1.5] text-stone-900 dark:border-[#3F6B1C] dark:bg-[#1F2E14] dark:text-stone-50">{result.data.replacement}</p>
            {result.data.why && (
              <p className="m-0 text-[14px] font-bold leading-[1.45] text-stone-600 dark:text-stone-300"><span className="font-black text-stone-900 dark:text-stone-50">Why:</span> {result.data.why}</p>
            )}
            {/\[[^\]]+\]/.test(result.data.replacement) && (
              <p className="m-0 text-[13.5px] font-extrabold leading-[1.4] text-[#9A3412] dark:text-[#FDBA74]">Fill in the part in [brackets] with your own point or evidence.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={apply} className={`${BTN_GREEN} min-h-[48px] flex-[1_1_130px] rounded-[14px] px-4 text-[15.5px]`}>{result.data.mode === 'after' ? 'Add it after' : 'Use this'}</button>
              <button type="button" onClick={close} className={`${BTN_WHITE} min-h-[48px] flex-[1_1_130px] rounded-[14px] px-4 text-[15.5px]`}>{result.data.mode === 'after' ? 'No thanks' : 'Keep mine'}</button>
            </div>
          </>
        ) : error ? (
          <>
            <LimitNote error={error} onUpgrade={onUpgrade} source="writing_help_limit" />
            <button type="button" onClick={close} className={`${BTN_WHITE} min-h-[44px] self-start rounded-[14px] px-4 text-[15px]`}>Close</button>
          </>
        ) : null}
      </div>
    );
  }

  if (!sel) return null;
  const kinds = sel.canRewrite ? KINDS : [];
  const btn = (primary: boolean) =>
    `inline-flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-2.5 text-[14px] text-white transition-colors disabled:opacity-70 ${primary ? 'bg-[#A560E8] font-black hover:bg-[#B070EE]' : 'font-extrabold hover:bg-white/10'}`;
  const lock = <span className="text-[#C9A0F0]"><LockIcon size={13} /></span>;
  return (
    <div
      role="toolbar"
      aria-label="Help with the selected text"
      onMouseDown={(e) => e.preventDefault()}
      className="ws-pop fixed z-[15] flex flex-wrap items-center justify-center gap-0.5 rounded-2xl bg-[#2A1540] p-1.5 shadow-[0_18px_30px_-14px_rgba(42,21,64,0.7)]"
      style={{ ...FONT, top: place.bar.top, left: place.bar.left, width: place.bar.width }}
    >
      {sel.canCheck && (
        <button type="button" disabled={!!busy} onClick={() => void askCheck(sel)} className={btn(true)}>
          {busy === 'check' ? <>{spinner} Reading…</> : <><img src="/icons/check-paragraph.webp" alt="" width={20} height={20} className="h-5 w-5 object-contain" /> Check this</>}
        </button>
      )}
      {kinds.map((k, n) => (
        <button key={k} type="button" disabled={!!busy} onClick={() => void ask(k)} className={btn(!sel.canCheck && n === 0)}>
          {busy === k ? <>{spinner} Thinking…</> : <>{KIND_SHORT[k]}{paid === false && !FREE_KINDS.includes(k) && lock}</>}
        </button>
      ))}
      {onFindSource && (
        <button type="button" disabled={!!busy} onClick={findSource} className={btn(false)}>
          <img src="/icons/citations.webp" alt="" width={20} height={20} className="h-5 w-5 object-contain" /> Find a source{paid === false && lock}
        </button>
      )}
    </div>
  );
}
