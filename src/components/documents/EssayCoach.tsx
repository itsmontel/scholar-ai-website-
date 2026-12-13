import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import { BTN_GREEN, BTN_PURPLE, BTN_WHITE, FONT } from '../landing/webStyle';
import { trackEvent } from '../../utils/analytics';
import { useTrialOffer } from '../../hooks/useTrialOffer';
import { LockIcon } from '../common/FreePreviewDivider';
import { CITE_STYLES, isCiteStyle, sameSource, sourceProblem, newSourceId, type CiteStyle, type Source } from '../../utils/citations';
import { insertInText, readReferences, refreshAuthorDate, writeReferences } from '../write/editorExtras';
import {
  CHECK_MIN_WORDS,
  GRADE_READY_SHARE,
  WritingError,
  countWords,
  fetchWritingUsage,
  requestSources,
  requestSuggestion,
  requestWritingHelp,
  resetDay,
  type CheckHelp,
  type EssayPlan,
  type FoundSource,
  type NextHelp,
  type StartHelp,
  type WritingUsage,
} from '../../utils/essayPlan';
import { CheckCard, LimitNote, STARTED_WORDS, VERDICT, readSections, spinner, tick, type SectionState } from './WritingHelp';
import { coachKey, coachPlugin, ghostKey, ghostPlugin, sameLayer, type CoachLayer, type Light } from './writerPlugins';

/**
 * The essay writer's coaching, shared by the card inside the draft and the
 * outline beside it.
 *
 *  - useEssayCoach keeps the outline in step with the draft, checks a
 *    paragraph when the student finishes it, and remembers each verdict.
 *  - ParagraphCoach is the card under the heading being written: what the
 *    paragraph is for, how far along it is, and the three things that help.
 *  - OutlineRail is the overview: every part, its light and its progress.
 *  - SourcesPanel finds real published work for a sentence and cites it.
 *  - useGhostSuggest shows the next few words in grey; Tab takes them.
 *
 * A grade is never shown for an unfinished draft. Each paragraph gets a
 * verdict, and a rough range is offered once the draft is nearly done.
 */

const CITE_STYLE_KEY = 'writescholar_editor_citation_style';
const SUGGEST_KEY = 'ws_writer_suggest';
const COACH_HIDDEN_KEY = 'ws_writer_coach_hidden';
const checksKey = (docId: string) => `ws_essay_checks_${docId}`;
const estimateKey = (docId: string) => `ws_essay_estimate_${docId}`;
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export interface StoredCheck { data: CheckHelp; words: number; at: number }
export interface StoredEstimate { low: string; high: string; holding: string; lift: string; words: number }
type Checks = Record<string, StoredCheck>;

function readJson<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
function writeJson(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage off: it lasts for this visit */ }
}

/** A paragraph has changed enough since its check that the verdict may no longer hold. */
const STALE_WORDS = 15;
const isStale = (c: StoredCheck | undefined, words: number) => !!c && Math.abs(words - c.words) >= STALE_WORDS;

export interface CoachApi {
  editor: Editor | null;
  plan: EssayPlan;
  /** False while a grade report is showing: the coach steps back. */
  enabled: boolean;
  sections: SectionState[];
  active: number;
  goTo: (i: number) => void;
  slotEl: HTMLElement;
  usage: WritingUsage | null;
  setUsage: (u: WritingUsage) => void;
  /** null until the account's plan is known. */
  paid: boolean | null;
  /** On the free plan, coaching covers the first paragraph only. */
  lockedAt: (i: number) => boolean;
  checkFor: (i: number) => StoredCheck | undefined;
  checking: number | null;
  checkError: { message: string; upgrade: boolean } | null;
  clearCheckError: () => void;
  runCheck: (i: number, auto?: boolean) => Promise<boolean>;
  sectionText: (i: number) => string;
  written: number;
  gradeReady: boolean;
  estimate: StoredEstimate | null;
  estimating: boolean;
  estimateError: string | null;
  runEstimate: () => Promise<void>;
}

export function useEssayCoach({ editor, plan, docId, enabled }: { editor: Editor | null; plan: EssayPlan | null; docId: string; enabled: boolean }): CoachApi | null {
  const [sections, setSections] = useState<SectionState[]>([]);
  const [active, setActive] = useState(0);
  const [usage, setUsage] = useState<WritingUsage | null>(null);
  const [checks, setChecks] = useState<Checks>(() => readJson<Checks>(checksKey(docId), {}));
  const [checking, setChecking] = useState<number | null>(null);
  const [checkError, setCheckError] = useState<{ message: string; upgrade: boolean } | null>(null);
  const [estimate, setEstimate] = useState<StoredEstimate | null>(() => readJson<StoredEstimate | null>(estimateKey(docId), null));
  const [estimating, setEstimating] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);

  const slotEl = useMemo(() => {
    const el = document.createElement('div');
    el.className = 'ws-coach-slot';
    el.contentEditable = 'false';
    return el;
  }, []);

  useEffect(() => {
    setChecks(readJson<Checks>(checksKey(docId), {}));
    setEstimate(readJson<StoredEstimate | null>(estimateKey(docId), null));
    setCheckError(null);
    setEstimateError(null);
  }, [docId]);

  useEffect(() => {
    if (!plan) return;
    let alive = true;
    fetchWritingUsage().then((u) => { if (alive) setUsage(u); }).catch(() => { /* the allowance lines stay hidden */ });
    return () => { alive = false; };
  }, [!!plan]); // eslint-disable-line react-hooks/exhaustive-deps

  // The slot and the heading lights are drawn by a plugin on this editor.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.registerPlugin(coachPlugin(slotEl));
    return () => { if (!editor.isDestroyed) editor.unregisterPlugin(coachKey); };
  }, [editor, slotEl]);

  // Section word counts and the "you are here" marker, in step with the draft.
  useEffect(() => {
    if (!editor || !plan) { setSections([]); return; }
    const sync = () => {
      if (editor.isDestroyed) return;
      const next = readSections(editor, plan);
      setSections(next);
      const at = editor.state.selection.from;
      let here = -1;
      next.forEach((s, i) => { if (s.headingPos !== -1 && at >= s.headingPos && at <= s.end) here = i; });
      if (here !== -1) setActive(here);
    };
    sync();
    editor.on('update', sync);
    editor.on('selectionUpdate', sync);
    return () => { editor.off('update', sync); editor.off('selectionUpdate', sync); };
  }, [editor, plan]);

  const paid = usage ? usage.paid : null;
  const lockedAt = useCallback((i: number) => paid === false && i > 0, [paid]);
  const checkFor = useCallback((i: number) => (plan ? checks[norm(plan.sections[i]?.heading ?? '')] : undefined), [plan, checks]);

  // Push the slot position and the lights to the editor whenever they change.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !plan) return;
    const st = sections[active];
    const heading = enabled && st && st.headingPos !== -1 ? editor.state.doc.nodeAt(st.headingPos) : null;
    const layer: CoachLayer = {
      slot: heading ? st.headingPos + heading.nodeSize : null,
      lights: enabled
        ? sections.flatMap((s, i) => {
          const c = checkFor(i);
          return c && s.headingPos !== -1 ? [{ pos: s.headingPos, verdict: c.data.verdict as Light, stale: isStale(c, s.words) }] : [];
        })
        : [],
    };
    const was = coachKey.getState(editor.state);
    if (sameLayer(was, layer)) return;
    // Moving the card from one heading to another changes the height of the
    // page above the cursor. Scroll by the difference so the line being
    // written stays where the student was looking.
    const moved = !!was && was.slot !== layer.slot;
    const topOf = () => { try { return editor.view.coordsAtPos(editor.state.selection.from).top; } catch { return null; } };
    const before = moved && editor.isFocused ? topOf() : null;
    editor.view.dispatch(editor.state.tr.setMeta(coachKey, layer));
    if (before == null) return;
    const settle = () => {
      const after = topOf();
      if (after == null || Math.abs(after - before) < 2) return;
      let el: HTMLElement | null = editor.view.dom.parentElement;
      while (el && !(el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      if (el) el.scrollTop += after - before; else window.scrollBy(0, after - before);
    };
    // Once now, and once after React has drawn the card into its new slot.
    settle();
    const raf = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(raf);
  }, [editor, plan, sections, active, enabled, checkFor]);

  const goTo = useCallback((i: number) => {
    setActive(i);
    if (!editor || !plan) return;
    const s = readSections(editor, plan)[i];
    if (!s || s.headingPos === -1) return;
    const pos = s.emptyParaPos !== -1 ? s.emptyParaPos + 1 : Math.max(1, s.end - 1);
    editor.chain().focus().setTextSelection(pos).scrollIntoView().run();
  }, [editor, plan]);

  const sectionText = useCallback((i: number) => {
    if (!editor || !plan) return '';
    const st = readSections(editor, plan)[i];
    const heading = st && st.headingPos !== -1 ? editor.state.doc.nodeAt(st.headingPos) : null;
    return st && heading ? editor.state.doc.textBetween(st.headingPos + heading.nodeSize, st.end, '\n\n').trim() : '';
  }, [editor, plan]);

  const checkingRef = useRef<number | null>(null);
  /** Automatic checks stop for this visit once the day's allowance is gone. */
  const autoOff = useRef(false);

  const runCheck = useCallback(async (i: number, auto = false): Promise<boolean> => {
    if (!editor || !plan || checkingRef.current != null) return false;
    const text = sectionText(i);
    const words = countWords(text);
    if (words < CHECK_MIN_WORDS) {
      if (!auto) setCheckError({ message: `Write at least ${CHECK_MIN_WORDS} words in this paragraph first, then check it.`, upgrade: false });
      return false;
    }
    checkingRef.current = i;
    setChecking(i);
    if (!auto) setCheckError(null);
    try {
      const s = plan.sections[i];
      const data = await requestWritingHelp({ kind: 'check', question: plan.question, thesis: plan.thesis, heading: s.heading, goal: s.goal, selection: text, section: i, auto });
      if (data.kind !== 'check') throw new WritingError('No feedback came back. Try again.');
      setChecks((all) => {
        const next = { ...all, [norm(s.heading)]: { data, words, at: Date.now() } };
        writeJson(checksKey(docId), next);
        return next;
      });
      if (data.usage) setUsage(data.usage);
      trackEvent('writer_paragraph_checked', { from: auto ? 'auto' : 'manual', kind: data.verdict, paid: !!data.usage?.paid });
      return true;
    } catch (e) {
      const err = e instanceof WritingError ? e : new WritingError('Could not check this paragraph. Try again.');
      if (auto) { if (err.quiet || err.locked || err.upgrade) autoOff.current = true; }
      else setCheckError({ message: err.message, upgrade: err.upgrade });
      return false;
    } finally {
      checkingRef.current = null;
      setChecking(null);
    }
  }, [editor, plan, docId, sectionText]);

  // A paragraph is checked by itself when the student moves on from it, or stops typing in it for a while.
  const latest = useRef({ sections, checks, paid, enabled });
  latest.current = { sections, checks, paid, enabled };
  const maybeAuto = useCallback((i: number) => {
    const now = latest.current;
    if (!plan || !now.enabled || autoOff.current || now.paid == null) return;
    if (now.paid === false && i > 0) return;
    const st = now.sections[i];
    const target = plan.sections[i]?.words ?? 0;
    if (!st || st.headingPos === -1) return;
    if (st.words < Math.max(CHECK_MIN_WORDS, Math.min(120, target * 0.6))) return;
    const stored = now.checks[norm(plan.sections[i].heading)];
    if (stored && !isStale(stored, st.words)) return;
    void runCheck(i, true);
  }, [plan, runCheck]);

  const prevActive = useRef(active);
  useEffect(() => {
    const prev = prevActive.current;
    prevActive.current = active;
    if (prev !== active) maybeAuto(prev);
  }, [active, maybeAuto]);
  const wordsNow = sections[active]?.words ?? 0;
  useEffect(() => {
    if (!enabled || wordsNow < CHECK_MIN_WORDS) return;
    const id = window.setTimeout(() => maybeAuto(active), 25000);
    return () => window.clearTimeout(id);
  }, [wordsNow, active, enabled, maybeAuto]);

  // Once per draft: the student has written a real paragraph.
  const written = sections.reduce((a, s) => a + s.words, 0);
  useEffect(() => {
    if (written < CHECK_MIN_WORDS) return;
    const key = `ws_writer_wrote_${docId}`;
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch { return; }
    trackEvent('writer_paragraph_written', { words: written });
  }, [written, docId]);

  const gradeReady = !!plan && written >= plan.wordTarget * GRADE_READY_SHARE;

  const runEstimate = useCallback(async () => {
    if (!editor || !plan || estimating) return;
    const refs = readReferences(editor).range;
    const parts: string[] = [];
    editor.state.doc.forEach((node, pos) => {
      if (node.type.name === 'heading' || (refs && pos >= refs.from)) return;
      const t = node.textContent.trim();
      if (t) parts.push(t);
    });
    const text = parts.join('\n\n');
    setEstimating(true);
    setEstimateError(null);
    try {
      const data = await requestWritingHelp({ kind: 'estimate', question: plan.question, thesis: plan.thesis, context: plan.brief, selection: text });
      if (data.kind !== 'estimate') throw new WritingError('No estimate came back. Try again.');
      const next: StoredEstimate = { low: data.low, high: data.high, holding: data.holding, lift: data.lift, words: countWords(text) };
      setEstimate(next);
      writeJson(estimateKey(docId), next);
      if (data.usage) setUsage(data.usage);
      trackEvent('writer_estimate', { words: next.words });
    } catch (e) {
      setEstimateError(e instanceof WritingError ? e.message : 'Could not estimate this draft. Try again.');
    } finally {
      setEstimating(false);
    }
  }, [editor, plan, docId, estimating]);

  if (!plan) return null;
  return {
    editor, plan, enabled, sections, active, goTo, slotEl, usage, setUsage, paid, lockedAt, checkFor,
    checking, checkError, clearCheckError: () => setCheckError(null), runCheck, sectionText,
    written, gradeReady, estimate, estimating, estimateError, runEstimate,
  };
}

/* ── Small shared pieces ────────────────────────────────────────── */
const LIGHT_DOT: Record<Light, string> = { on_track: 'bg-[#58CC02]', nearly: 'bg-[#FF9600]', needs_work: 'bg-[#FF4B4B]' };
const eyebrow = 'm-0 text-[11.5px] font-black uppercase tracking-[0.12em] text-[#7733B5] dark:text-[#C9A0F0]';

/** "your free trial" for an account that can start one, "Pro" for everyone else. */
function useOfferWords() {
  const offer = useTrialOffer();
  return { cta: offer.cta, withWhat: offer.trial ? `your free ${offer.days}-day trial` : 'Pro' };
}

function WordBar({ words, target }: { words: number; target: number }) {
  const pct = Math.min(100, Math.round((words / Math.max(1, target)) * 100));
  const done = words >= target * 0.8;
  return (
    <div className="flex items-center gap-2.5">
      <span className="h-2 flex-1 overflow-hidden rounded-full bg-[#EADCFB] dark:bg-stone-700">
        <span className={`block h-full rounded-full transition-[width,background-color] duration-500 ease-out ${done ? 'bg-[#58CC02]' : 'bg-[#A560E8]'}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="shrink-0 text-[12.5px] font-extrabold tabular-nums text-stone-600 dark:text-stone-300">{words} of about {target} words</span>
    </div>
  );
}

/* ── The card inside the paragraph ──────────────────────────────── */
export function ParagraphCoach({
  coach,
  onUpgrade,
  onFindSources,
}: {
  coach: CoachApi;
  onUpgrade: (source?: string) => void;
  /** Open the sources panel for a sentence (or for the paragraph's goal when nothing is written). */
  onFindSources: (claim: string) => void;
}) {
  const { editor, plan, active: i, sections } = coach;
  const s = plan.sections[i];
  const st = sections[i];
  const words = st?.words ?? 0;
  const locked = coach.lockedAt(i);
  const check = coach.checkFor(i);
  const stale = isStale(check, words);
  const offer = useOfferWords();

  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(COACH_HIDDEN_KEY) === '1'; } catch { return false; } });
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState<StartHelp | null>(null);
  const [next, setNext] = useState<{ data: NextHelp; added?: { from: number; to: number; text: string; source: boolean } } | null>(null);
  const [notes, setNotes] = useState(false);
  const [error, setError] = useState<{ message: string; upgrade: boolean } | null>(null);

  // Each paragraph starts clean.
  useEffect(() => { setHelp(null); setNext(null); setNotes(false); setError(null); coach.clearCheckError(); }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  const lockSeen = useRef(false);
  useEffect(() => {
    if (!locked || hidden || lockSeen.current) return;
    lockSeen.current = true;
    trackEvent('lock_viewed', { tab: 'writer_coach' });
  }, [locked, hidden]);

  const toggleHidden = (v: boolean) => {
    setHidden(v);
    try { if (v) localStorage.setItem(COACH_HIDDEN_KEY, '1'); else localStorage.removeItem(COACH_HIDDEN_KEY); } catch { /* noop */ }
  };

  if (!editor || !s || !st || st.headingPos === -1 || !coach.enabled) return null;

  const fail = (e: unknown, fallback: string) => {
    const err = e instanceof WritingError ? e : new WritingError(fallback);
    if (err.locked) { onUpgrade('writer_coach'); return; }
    setError({ message: err.message, upgrade: err.upgrade });
  };

  const citationsHere = () => {
    let n = 0;
    editor.state.doc.nodesBetween(st.headingPos, Math.min(st.end, editor.state.doc.content.size), (node) => {
      if (node.isText && node.marks.some((m) => m.type.name === 'citeRef')) n++;
      return true;
    });
    return n;
  };

  const askStart = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = await requestWritingHelp({ kind: 'start', question: plan.question, thesis: plan.thesis, heading: s.heading, goal: s.goal, context: editor.getText().slice(-6000), section: i });
      if (data.kind !== 'start') throw new WritingError('No suggestion came back. Try again.');
      setNext(null);
      setNotes(false);
      setHelp(data);
      if (data.usage) coach.setUsage(data.usage);
      trackEvent('tool_next_step', { tool: 'writing_help', from: 'start' });
    } catch (e) {
      fail(e, 'Could not get a suggestion. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const askNext = async () => {
    if (busy) return;
    const soFar = coach.sectionText(i);
    if (countWords(soFar) < STARTED_WORDS) { void askStart(); return; }
    setBusy(true);
    setError(null);
    try {
      const data = await requestWritingHelp({
        kind: 'next',
        question: plan.question,
        thesis: plan.thesis,
        heading: s.heading,
        goal: s.goal,
        selection: soFar,
        context: editor.getText().slice(-4000),
        section: i,
        place: {
          index: i,
          total: plan.sections.length,
          outline: plan.sections.map((x) => `${x.heading}: ${x.goal}`.slice(0, 220)),
          words: countWords(soFar),
          target: s.words,
          citations: citationsHere(),
        },
      });
      if (data.kind !== 'next') throw new WritingError('No suggestion came back. Try again.');
      setHelp(null);
      setNotes(false);
      setNext({ data });
      if (data.usage) coach.setUsage(data.usage);
      trackEvent('tool_next_step', { tool: 'writing_help', from: 'next' });
    } catch (e) {
      fail(e, 'Could not get a suggestion. Try again.');
    } finally {
      setBusy(false);
    }
  };

  /** An opening sentence goes into the paragraph's empty line, or a new one at its end. */
  const useStarter = (text: string) => {
    const live = readSections(editor, plan)[i];
    if (!live || live.headingPos === -1) return;
    if (live.emptyParaPos !== -1) editor.chain().focus().insertContentAt(live.emptyParaPos + 1, `${text} `).run();
    else editor.chain().focus().insertContentAt(live.end, { type: 'paragraph', content: [{ type: 'text', text: `${text} ` }] }).run();
    setHelp(null);
  };

  /** Carry on the paragraph: the words go on the end of its last line and the cursor waits after them. */
  const continueWith = (starter: string) => {
    if (!next) return;
    const live = readSections(editor, plan)[i];
    if (!live || live.headingPos === -1) return;
    const text = starter.replace(/\s*(\.{3}|…)\s*$/, '').trim();
    let at = -1;
    editor.state.doc.forEach((node, pos) => {
      if (pos > live.headingPos && pos < live.end && node.type.name === 'paragraph' && node.textContent.trim()) at = pos + node.nodeSize - 1;
    });
    if (at === -1) { useStarter(text); setNext(null); return; }
    const lead = /\s$/.test(editor.state.doc.textBetween(Math.max(1, at - 1), at, ' ')) ? '' : ' ';
    const inserted = `${lead}${text} `;
    editor.chain().focus().insertContentAt(at, inserted).scrollIntoView().run();
    // A "[your source]" spot is selected, so a citation drops straight into it.
    const spot = inserted.match(/\[[^\]]*(?:source|reference|citation)[^\]]*\]/i);
    if (spot && spot.index !== undefined) {
      const from = at + spot.index;
      editor.chain().focus().setTextSelection({ from, to: from + spot[0].length }).run();
    }
    setNext({ ...next, added: { from: at, to: at + inserted.length, text: inserted, source: !!spot } });
    trackEvent('tool_next_step', { tool: 'writing_help', from: 'next_added' });
  };

  const undoContinue = () => {
    if (!next?.added) return;
    const { from, to, text } = next.added;
    if (to <= editor.state.doc.content.size && editor.state.doc.textBetween(from, to, '') === text) editor.chain().focus().deleteRange({ from, to }).run();
    setNext({ ...next, added: undefined });
  };

  const findEvidence = () => {
    if (coach.paid === false) { trackEvent('upgrade_clicked', { source: 'writer_sources' }); onUpgrade('writer_sources'); return; }
    // The last two sentences are what most needs backing; with nothing written, the paragraph's job is.
    const text = coach.sectionText(i);
    const sentences = text.match(/[^.!?]+[.!?]+/g) ?? (text ? [text] : []);
    onFindSources(sentences.slice(-2).join(' ').trim() || `${s.heading}. ${s.goal}`);
  };

  const check_ = async () => {
    setHelp(null);
    setNext(null);
    const ok = await coach.runCheck(i);
    if (ok) setNotes(true);
  };

  const checkingThis = coach.checking === i;
  const shownError = error ?? coach.checkError;
  const started = words >= STARTED_WORDS;
  const ghost = `${BTN_WHITE} min-h-[44px] rounded-xl px-3.5 text-[14px]`;

  const card = hidden ? (
    <div className="my-2 flex select-none items-center gap-2" style={FONT}>
      <button type="button" onClick={() => toggleHidden(false)} className="inline-flex min-h-[36px] items-center gap-2 rounded-full border border-[#E4D4F8] bg-[#FBF8FF] px-3.5 text-[13px] font-black text-[#7733B5] hover:bg-[#F3EAFF] dark:border-stone-700 dark:bg-stone-800 dark:text-[#C9A0F0]">
        <img src="/icons/tip.webp" alt="" width={18} height={18} className="h-[18px] w-[18px] object-contain" />
        Show the coach for this paragraph
      </button>
      {check && <span className={`h-2.5 w-2.5 rounded-full ${LIGHT_DOT[check.data.verdict]} ${stale ? 'opacity-40' : ''}`} aria-label={VERDICT[check.data.verdict].label} />}
    </div>
  ) : (
    <section aria-label={`Coach for ${s.heading}`} className="my-3 flex select-none flex-col gap-3 rounded-[20px] border border-[#E4D4F8] bg-[#FBF8FF] p-4 text-left shadow-[0_18px_36px_-28px_rgba(90,45,140,0.55)] dark:border-stone-700 dark:bg-stone-800" style={FONT}>
      <div className="flex items-start gap-3">
        <img src="/icons/tip.webp" alt="" width={34} height={34} className="mt-0.5 h-[34px] w-[34px] shrink-0 object-contain" />
        <div className="min-w-0 flex-1">
          <p className={eyebrow}>What this paragraph needs to do</p>
          <p className="m-0 mt-1 text-[14.5px] font-bold leading-[1.45] text-stone-800 dark:text-stone-100">{s.goal}</p>
        </div>
        <button type="button" onClick={() => toggleHidden(true)} aria-label="Hide the coach" className="-mr-1 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-[#EFE5FA] dark:text-stone-400 dark:hover:bg-stone-700">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <WordBar words={words} target={s.words} />

      {check && !notes && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-xl bg-white px-3 py-2.5 dark:bg-stone-900">
          <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-black uppercase tracking-[0.08em] ${VERDICT[check.data.verdict].tone}`}>{VERDICT[check.data.verdict].label}</span>
          <p className="m-0 min-w-0 flex-1 basis-[220px] text-[14px] font-bold leading-[1.4] text-stone-700 dark:text-stone-200">
            {stale ? 'You have changed this paragraph since it was checked.' : check.data.summary}
          </p>
          {!locked && (
            <button type="button" onClick={() => (stale ? void check_() : setNotes(true))} disabled={checkingThis} className="min-h-[36px] text-[14px] font-black text-[#7733B5] underline underline-offset-2 dark:text-[#C9A0F0]">
              {checkingThis ? 'Reading…' : stale ? 'Check it again' : check.data.fixes.length > 0 ? `See ${check.data.fixes.length === 1 ? 'the fix' : `${check.data.fixes.length} fixes`}` : 'See the notes'}
            </button>
          )}
        </div>
      )}

      {locked ? (
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#E4D4F8] bg-white p-3 dark:border-stone-700 dark:bg-stone-900">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#F3EAFF] text-[#7733B5] dark:bg-[#A560E8]/20 dark:text-[#C9A0F0]"><LockIcon size={18} /></span>
          <p className="m-0 min-w-0 flex-1 basis-[220px] text-[14px] font-extrabold leading-[1.4] text-stone-800 dark:text-stone-100">
            Openings, evidence and checks for the rest of your essay come with {offer.withWhat}.
            <span className="block font-bold text-stone-500 dark:text-stone-400">Your first paragraph is free.</span>
          </p>
          <button type="button" onClick={() => { trackEvent('upgrade_clicked', { source: 'writer_coach' }); onUpgrade('writer_coach'); }} className={`${BTN_GREEN} min-h-[46px] rounded-xl px-4 text-[14.5px]`}>{offer.cta}</button>
        </div>
      ) : help ? (
        <div aria-live="polite" className="flex flex-col gap-2">
          <p className="m-0 text-[11.5px] font-black uppercase tracking-[0.12em] text-[#2F6B00] dark:text-[#8FE04A]">Two ways to open it</p>
          {help.starters.map((t, n) => (
            <div key={t} style={{ animationDelay: `${n * 90}ms` }} className="ws-rise flex flex-wrap items-center gap-2.5 rounded-xl border border-[#BFE89A] bg-[#F4FCEB] p-2.5 dark:border-[#3F6B1C] dark:bg-[#1F2E14]">
              <p className="m-0 min-w-0 flex-1 basis-[260px] text-[14.5px] font-extrabold leading-[1.45] text-stone-900 dark:text-stone-50">{t}</p>
              <button type="button" onClick={() => useStarter(t)} className={`${BTN_GREEN} min-h-[44px] rounded-xl px-4 text-[14.5px]`}>Use this</button>
            </div>
          ))}
          {help.questions.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              <li className={eyebrow}>Then answer these</li>
              {help.questions.map((q) => (
                <li key={q} className="flex gap-2 text-[14px] font-bold leading-[1.4] text-stone-700 dark:text-stone-200"><span aria-hidden className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-[#A560E8]" />{q}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void askStart()} className={ghost}>{busy ? <>{spinner} Thinking…</> : 'Show me others'}</button>
            <button type="button" onClick={() => setHelp(null)} className="min-h-[44px] px-2 text-[14px] font-black text-stone-600 underline dark:text-stone-300">I will write it myself</button>
          </div>
        </div>
      ) : next ? (
        <div aria-live="polite" className="flex flex-col gap-2">
          {next.data.sofar && (
            <p className="m-0 rounded-xl bg-white px-3 py-2.5 text-[14px] font-bold leading-[1.45] text-stone-800 dark:bg-stone-900 dark:text-stone-100"><span className="font-black text-[#7733B5] dark:text-[#C9A0F0]">So far: </span>{next.data.sofar}</p>
          )}
          {next.added ? (
            <div className="ws-rise flex flex-col gap-2 rounded-xl border border-[#BFE89A] bg-[#F4FCEB] p-2.5 dark:border-[#3F6B1C] dark:bg-[#1F2E14]">
              <p className="m-0 flex items-center gap-2 text-[14.5px] font-black text-[#2F6B00] dark:text-[#8FE04A]">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#58CC02] text-white"><span className="ws-tick">{tick}</span></span>
                {next.added.source ? 'Added. Now back it up with a source.' : 'Added. Finish the sentence from there.'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {next.added.source && <button type="button" onClick={findEvidence} className={`${BTN_PURPLE} min-h-[44px] rounded-xl px-4 text-[14.5px]`}>Find a source</button>}
                <button type="button" onClick={undoContinue} className="min-h-[40px] px-1 text-[14px] font-black text-stone-600 underline dark:text-stone-300">Undo</button>
              </div>
            </div>
          ) : (
            next.data.moves.map((m, n) => (
              <div key={`${n}-${m.what}`} style={{ animationDelay: `${n * 90}ms` }} className="ws-rise flex flex-wrap items-center gap-2.5 rounded-xl border border-[#BFE89A] bg-[#F4FCEB] p-2.5 dark:border-[#3F6B1C] dark:bg-[#1F2E14]">
                <div className="min-w-0 flex-1 basis-[260px]">
                  <p className="m-0 text-[14.5px] font-black leading-[1.35] text-stone-900 dark:text-stone-50">{m.what}</p>
                  <p className="m-0 mt-1 text-[14px] font-bold italic leading-[1.45] text-stone-600 dark:text-stone-300">{m.starter.replace(/\s*(\.{3}|…)\s*$/, '')}<span aria-hidden className="text-stone-400"> …</span></p>
                </div>
                <button type="button" onClick={() => continueWith(m.starter)} className={`${BTN_GREEN} min-h-[44px] rounded-xl px-4 text-[14.5px]`}>Add this</button>
              </div>
            ))
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void askNext()} className={ghost}>{busy ? <>{spinner} Reading your paragraph…</> : next.added ? 'What comes after this?' : 'Show me other ideas'}</button>
            <button type="button" onClick={() => setNext(null)} className="min-h-[44px] px-2 text-[14px] font-black text-stone-600 underline dark:text-stone-300">{next.added ? 'Done' : 'I will write it myself'}</button>
          </div>
        </div>
      ) : notes && check ? (
        <CheckCard
          editor={editor}
          data={check.data}
          near={st.headingPos}
          plan={plan}
          busy={checkingThis}
          onAgain={() => void check_()}
          onClose={() => setNotes(false)}
          onUpgrade={onUpgrade}
          onUsage={coach.setUsage}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void (started ? askNext() : askStart())} className={`${BTN_PURPLE} min-h-[46px] flex-[1_1_190px] rounded-xl px-4 text-[14.5px]`}>
            {busy ? <>{spinner} {started ? 'Reading your paragraph…' : 'Thinking…'}</> : started ? 'What should I write next?' : 'Help me open it'}
          </button>
          <button type="button" onClick={findEvidence} className={`${ghost} flex-[1_1_150px]`}>
            <img src="/icons/citations.webp" alt="" width={22} height={22} className="h-[22px] w-[22px] object-contain" />
            Find evidence
            {coach.paid === false && <LockIcon size={14} />}
          </button>
          {words >= CHECK_MIN_WORDS && (
            <button type="button" disabled={checkingThis} onClick={() => void check_()} className={`${ghost} flex-[1_1_150px]`}>
              {checkingThis ? <>{spinner} Reading…</> : <><img src="/icons/check-paragraph.webp" alt="" width={22} height={22} className="h-[22px] w-[22px] object-contain" /> Check paragraph</>}
            </button>
          )}
        </div>
      )}

      {shownError && <LimitNote error={shownError} onUpgrade={onUpgrade} source="writing_help_limit" />}
    </section>
  );

  return createPortal(card, coach.slotEl);
}

/* ── Grade estimate: only for a nearly finished draft, and only ever a range ── */
export function GradeEstimate({ coach, onUpgrade }: { coach: CoachApi; onUpgrade: (source?: string) => void }) {
  const offer = useOfferWords();
  const { plan, written, gradeReady, estimate } = coach;
  const need = Math.round(plan.wordTarget * GRADE_READY_SHARE);
  const shell = 'rounded-2xl border border-[#E4D4F8] bg-[#FBF8FF] p-3 dark:border-stone-700 dark:bg-stone-800';

  if (!gradeReady) {
    const pct = Math.min(100, Math.round((written / Math.max(1, need)) * 100));
    return (
      <div className={shell}>
        <div className="flex items-center gap-2.5">
          <img src="/icons/target.webp" alt="" width={30} height={30} className="h-[30px] w-[30px] shrink-0 object-contain" />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[14px] font-black text-stone-900 dark:text-stone-50">Grade estimate at {need.toLocaleString('en-US')} words</p>
            <p className="m-0 text-[12.5px] font-bold leading-[1.35] text-stone-500 dark:text-stone-400">An unfinished essay cannot be graded fairly. Until then, each paragraph is checked as you finish it.</p>
          </div>
        </div>
        <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[#EADCFB] dark:bg-stone-700"><span className="block h-full rounded-full bg-[#A560E8] transition-[width] duration-500" style={{ width: `${pct}%` }} /></span>
      </div>
    );
  }

  if (coach.paid === false) {
    return (
      <div className={`${shell} flex items-center gap-2.5`}>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F3EAFF] text-[#7733B5] dark:bg-[#A560E8]/20 dark:text-[#C9A0F0]"><LockIcon size={16} /></span>
        <p className="m-0 min-w-0 flex-1 text-[13.5px] font-extrabold leading-[1.35] text-stone-800 dark:text-stone-100">Your grade estimate is ready with {offer.withWhat}.</p>
        <button type="button" onClick={() => { trackEvent('upgrade_clicked', { source: 'writer_estimate' }); onUpgrade('writer_estimate'); }} className={`${BTN_GREEN} min-h-[42px] rounded-xl px-3 text-[13.5px]`}>Unlock</button>
      </div>
    );
  }

  const old = !!estimate && Math.abs(written - estimate.words) >= 100;
  return (
    <div className={shell}>
      {estimate ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2.5">
            <span className="rounded-xl bg-[#FFC800] px-3 py-1 text-[18px] font-black tracking-[-0.01em] text-[#3D2A00]">{estimate.low.replace('-', '−')} to {estimate.high.replace('-', '−')}</span>
            <span className="text-[12px] font-black uppercase tracking-[0.1em] text-stone-500 dark:text-stone-400">Estimate</span>
          </div>
          {estimate.holding && <p className="m-0 text-[13.5px] font-bold leading-[1.4] text-stone-700 dark:text-stone-200">{estimate.holding}</p>}
          {estimate.lift && <p className="m-0 text-[13.5px] font-bold leading-[1.4] text-stone-700 dark:text-stone-200"><span className="font-black text-[#2F6B00] dark:text-[#8FE04A]">To raise it: </span>{estimate.lift}</p>}
          <p className="m-0 text-[12px] font-bold leading-[1.35] text-stone-500 dark:text-stone-400">A rough range from one read, not your mark. Grade the draft for the full, line by line result.</p>
          {old && (
            <button type="button" disabled={coach.estimating} onClick={() => void coach.runEstimate()} className="min-h-[36px] self-start text-[13.5px] font-black text-[#7733B5] underline dark:text-[#C9A0F0]">{coach.estimating ? 'Reading your draft…' : 'You have written more since. Estimate again'}</button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-2.5">
          <img src="/icons/target.webp" alt="" width={30} height={30} className="h-[30px] w-[30px] shrink-0 object-contain" />
          <p className="m-0 min-w-0 flex-1 text-[13.5px] font-extrabold leading-[1.35] text-stone-800 dark:text-stone-100">Nearly done. See roughly where this draft sits.</p>
          <button type="button" disabled={coach.estimating} onClick={() => void coach.runEstimate()} className={`${BTN_PURPLE} min-h-[42px] rounded-xl px-3 text-[13.5px]`}>{coach.estimating ? <>{spinner} Reading…</> : 'Estimate my grade'}</button>
        </div>
      )}
      {coach.estimateError && <p role="alert" className="m-0 mt-2 text-[13px] font-extrabold text-[#991B1B]">{coach.estimateError}</p>}
    </div>
  );
}

/* ── The outline beside the draft ───────────────────────────────── */
export function OutlineRail({
  coach,
  onGrade,
  onUpgrade,
  onRemovePlan,
  checkSignal = 0,
}: {
  coach: CoachApi;
  /** Bump to check the paragraph being written (the "not finished yet" prompt does this). */
  checkSignal?: number;
  onGrade: () => void;
  onUpgrade: (source?: string) => void;
  /** Called after the outline headings are taken out of the draft. */
  onRemovePlan: () => void;
}) {
  const { editor, plan, sections, active, usage } = coach;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const allStarted = sections.length > 0 && sections.every((s) => s.headingPos === -1 || s.words > 0);

  // "Check a paragraph instead": the one being written, or the last one with enough in it.
  useEffect(() => {
    if (checkSignal <= 0 || !editor) return;
    const enough = (i: number) => (sections[i]?.words ?? 0) >= CHECK_MIN_WORDS && !coach.lockedAt(i);
    let target = enough(active) ? active : -1;
    if (target === -1) for (let i = sections.length - 1; i >= 0; i--) if (enough(i)) { target = i; break; }
    if (target === -1) return;
    coach.goTo(target);
    void coach.runCheck(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkSignal]);

  const removeHeadings = () => {
    if (!editor) return;
    const tr = editor.state.tr;
    const live = readSections(editor, plan).filter((s) => s.headingPos !== -1).sort((a, b) => b.headingPos - a.headingPos);
    for (const s of live) {
      const node = editor.state.doc.nodeAt(s.headingPos);
      if (node) tr.delete(s.headingPos, s.headingPos + node.nodeSize);
    }
    editor.view.dispatch(tr);
    onRemovePlan();
  };

  // "3 of 6 paragraphs on track · 1 needs work": progress without pretending to be a grade.
  const tally = { on_track: 0, nearly: 0, needs_work: 0 };
  plan.sections.forEach((_, i) => { const c = coach.checkFor(i); if (c) tally[c.data.verdict]++; });
  const checked = tally.on_track + tally.nearly + tally.needs_work;
  const total = plan.sections.length;

  return (
    <div className="flex h-full min-h-0 flex-col" style={FONT}>
      <div className="flex-1 overflow-y-auto px-4 pb-4 pt-5">
        <div className="flex items-center gap-2.5">
          <img src="/icons/outline.webp" alt="" width={44} height={44} className="h-11 w-11 shrink-0 object-contain" />
          <div className="min-w-0">
            <h2 className="m-0 text-[19px] font-black leading-tight text-stone-900 dark:text-stone-50">Your outline</h2>
            <p className="m-0 text-[13px] font-extrabold text-stone-500 dark:text-stone-400">{coach.written.toLocaleString('en-US')} of about {plan.wordTarget.toLocaleString('en-US')} words</p>
          </div>
        </div>

        <p className="m-0 mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl bg-[#FBF8FF] px-3 py-2.5 text-[13.5px] font-extrabold text-stone-700 dark:bg-stone-800 dark:text-stone-200" aria-live="polite">
          {checked === 0 ? (
            <>Each paragraph is checked when you finish it.</>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#58CC02]" />{tally.on_track} of {total} on track</span>
              {tally.nearly > 0 && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#FF9600]" />{tally.nearly} nearly there</span>}
              {tally.needs_work > 0 && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#FF4B4B]" />{tally.needs_work} {tally.needs_work === 1 ? 'needs' : 'need'} work</span>}
            </>
          )}
        </p>

        <div className="mt-3 rounded-2xl bg-[#FBF8FF] p-3 dark:bg-stone-800">
          <p className={eyebrow}>Your thesis</p>
          <p className="m-0 mt-1 text-[14px] font-bold leading-[1.4] text-stone-700 dark:text-stone-200">{plan.thesis}</p>
        </div>

        <ol className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
          {plan.sections.map((s, i) => {
            const st = sections[i];
            const missing = !!st && st.headingPos === -1;
            const words = st?.words ?? 0;
            const done = words >= s.words * 0.8;
            const on = active === i && !missing;
            const pct = Math.min(100, Math.round((words / Math.max(1, s.words)) * 100));
            const c = coach.checkFor(i);
            const stale = isStale(c, words);
            const locked = coach.lockedAt(i);
            return (
              <li key={`${s.heading}-${i}`} className={`rounded-2xl border-2 ${on ? 'border-[#A560E8] bg-[#F7F1FF] dark:bg-[#A560E8]/15' : 'border-transparent'}`}>
                <button
                  type="button"
                  disabled={missing}
                  aria-current={on ? 'true' : undefined}
                  onClick={() => coach.goTo(i)}
                  className="flex min-h-[48px] w-full items-center gap-2.5 rounded-2xl px-2.5 py-2 text-left disabled:cursor-default"
                >
                  {coach.checking === i ? (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center text-[#A560E8]">{spinner}</span>
                  ) : c ? (
                    <span aria-label={stale ? `${VERDICT[c.data.verdict].label}, edited since` : VERDICT[c.data.verdict].label} className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white ${LIGHT_DOT[c.data.verdict]} ${stale ? 'opacity-40' : ''}`}>{c.data.verdict === 'on_track' && tick}</span>
                  ) : (
                    <span className={`h-5 w-5 shrink-0 rounded-full ${words > 0 ? 'border-[3px] border-[#A560E8]' : 'border-2 border-stone-300 dark:border-stone-600'}`} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className={`flex items-center gap-1.5 text-[15px] ${on ? 'font-black text-[#7733B5] dark:text-[#C9A0F0]' : missing ? 'font-bold text-stone-400 line-through' : 'font-extrabold text-stone-800 dark:text-stone-100'}`}>
                      <span className="truncate">{s.heading}</span>
                      {locked && <span className="shrink-0 text-stone-400"><LockIcon size={13} /></span>}
                    </span>
                    {!missing && (
                      <span className="mt-1 flex items-center gap-2">
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EADCFB] dark:bg-stone-700"><span className={`block h-full rounded-full transition-[width,background-color] duration-500 ease-out ${done ? 'bg-[#58CC02]' : 'bg-[#A560E8]'}`} style={{ width: `${pct}%` }} /></span>
                        <span className="shrink-0 text-[12px] font-extrabold tabular-nums text-stone-500 dark:text-stone-400">{words} / {s.words}</span>
                      </span>
                    )}
                  </span>
                </button>
                {on && c && !stale && (
                  <p className="m-0 px-3 pb-2.5 text-[13.5px] font-bold leading-[1.4] text-stone-600 dark:text-stone-300">{c.data.summary}</p>
                )}
              </li>
            );
          })}
        </ol>

        <div className="mt-3 rounded-2xl border border-[#F5DF94] bg-[#FFF9E5] p-3 dark:border-[#6B5A1C] dark:bg-[#2E2814]">
          <p className="m-0 text-[14.5px] font-black text-stone-900 dark:text-stone-50">You write, it helps</p>
          <p className="m-0 mt-0.5 text-[13.5px] font-bold leading-[1.4] text-stone-600 dark:text-stone-300">The coach sits under the heading you are writing. Grey text is a suggested next sentence: press Tab to take it, or keep typing to ignore it. Select any sentence for more.</p>
        </div>

        {allStarted && (
          confirmRemove ? (
            <div className="mt-3 flex flex-col gap-2 rounded-2xl border border-[#E4D4F8] p-3 dark:border-stone-700">
              <p className="m-0 text-[14px] font-extrabold text-stone-800 dark:text-stone-100">Take the outline headings out of your essay? Your paragraphs stay.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={removeHeadings} className={`${BTN_PURPLE} min-h-[44px] rounded-xl px-4 text-[14.5px]`}>Remove headings</button>
                <button type="button" onClick={() => setConfirmRemove(false)} className={`${BTN_WHITE} min-h-[44px] rounded-xl px-4 text-[14.5px]`}>Keep them</button>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmRemove(true)} className="mt-3 min-h-[44px] text-left text-[14px] font-black text-[#7733B5] underline dark:text-[#C9A0F0]">Finished? Remove the outline headings</button>
          )
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-[#EFE5FA] px-4 py-3 dark:border-stone-700">
        <GradeEstimate coach={coach} onUpgrade={onUpgrade} />
        <button type="button" onClick={onGrade} className={`${coach.gradeReady ? `${BTN_GREEN} min-h-[52px] text-[16px]` : `${BTN_WHITE} min-h-[48px] text-[15px]`} w-full rounded-2xl px-4`}>{coach.gradeReady ? 'Grade this draft' : 'Grade the whole draft'}</button>
        {usage && (
          <p className="m-0 text-center text-[12.5px] font-extrabold text-stone-500 dark:text-stone-400">{usage.helpsLeft} of {usage.helpsLimit} writing helps left{resetDay(usage.resetsAt) ? `, more on ${resetDay(usage.resetsAt)}` : usage.paid ? ' this period' : ' this month'}</p>
        )}
      </div>
    </div>
  );
}

/* ── Real sources for a sentence ────────────────────────────────── */
const toSource = (f: FoundSource): Source => ({
  id: '',
  kind: f.kind,
  authors: f.authors.map((a) => (a.given ? `${a.family}, ${a.given}` : a.family)).join('\n'),
  org: false,
  year: f.year,
  title: f.title,
  container: f.container,
  publisher: f.publisher,
  place: '',
  volume: f.volume,
  issue: f.issue,
  pages: f.pages,
  url: f.url,
  accessed: '',
});
const authorLine = (f: FoundSource) => {
  const names = f.authors.map((a) => a.family);
  return names.length <= 2 ? names.join(' and ') : `${names[0]} et al.`;
};

export function SourcesPanel({
  editor,
  plan,
  claim,
  onClose,
}: {
  editor: Editor;
  plan: EssayPlan | null;
  /** The sentence that needs backing up. */
  claim: string;
  onClose: () => void;
}) {
  const existing = useMemo(() => readReferences(editor), [editor]);
  const [style, setStyle] = useState<CiteStyle>(() => {
    if (existing.style) return existing.style;
    try { const v = localStorage.getItem(CITE_STYLE_KEY); return isCiteStyle(v) ? v : 'APA'; } catch { return 'APA'; }
  });
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [results, setResults] = useState<FoundSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [openAbstract, setOpenAbstract] = useState<string | null>(null);

  const search = useCallback(async (typed?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await requestSources(typed ? { query: typed } : { claim, question: plan?.question, thesis: plan?.thesis });
      setResults(data.sources);
      if (!typed && data.queries[0]) setQuery(data.queries[0]);
      if (data.sources.length === 0) setError('Nothing matched. Try fewer, plainer search words: the topic and the angle.');
    } catch (e) {
      setResults([]);
      setError(e instanceof WritingError ? e.message : 'Could not search for sources. Try again.');
    } finally {
      setLoading(false);
    }
  }, [claim, plan]);

  useEffect(() => { void search(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cite = (f: FoundSource) => {
    const draft = toSource(f);
    if (sourceProblem(draft)) { setError('That record is missing details a reference needs. Add it yourself with Cite a source.'); return; }
    const now = readReferences(editor);
    const sources = now.sources;
    // The citation goes before the full stop, where every style wants it.
    const { from, empty } = editor.state.selection;
    if (empty && from > 1 && /[.,;:]/.test(editor.state.doc.textBetween(from - 1, from, '\n'))) editor.commands.setTextSelection(from - 1);
    const had = sources.find((x) => sameSource(x, draft));
    if (had) {
      insertInText(editor, had, sources, style, '');
    } else {
      const source: Source = { ...draft, id: newSourceId() };
      const next = [...sources, source];
      insertInText(editor, source, next, style, '');
      writeReferences(editor, next, style);
      refreshAuthorDate(editor, sources, next, style);
    }
    try { localStorage.setItem(CITE_STYLE_KEY, style); } catch { /* noop */ }
    trackEvent('writer_source_cited', { kind: style });
    onClose();
  };

  const chip = (on: boolean) => `min-h-[38px] rounded-full border-2 px-3 text-[13.5px] transition-colors ${on ? 'border-[#8A48C7] bg-[#A560E8] font-black text-white' : 'border-[#E4D4F8] bg-[#F7F1FF] font-extrabold text-stone-800 hover:border-[#C9A0F0] dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100'}`;

  return (
    <div className="fixed inset-0 z-[230] flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="sources-title" style={FONT}>
      <div className="ws-fade absolute inset-0 bg-[#2A1540]/70" onClick={onClose} aria-hidden />
      <div className="ws-pop relative flex max-h-[92dvh] w-full max-w-[660px] flex-col overflow-hidden rounded-t-[28px] border-b-[6px] border-[#D9C2F2] bg-white shadow-[0_30px_60px_-20px_rgba(42,21,64,0.6)] dark:border-stone-700 dark:bg-stone-900 sm:rounded-[28px]">
        <div className="flex items-start gap-3 px-5 pt-5">
          <img src="/icons/citations.webp" alt="" width={48} height={48} className="h-12 w-12 shrink-0 object-contain" />
          <div className="min-w-0 flex-1">
            <h2 id="sources-title" className="m-0 text-[22px] font-black leading-tight text-stone-900 dark:text-stone-50">Sources for this point</h2>
            <p className="m-0 mt-0.5 text-[14px] font-bold leading-[1.4] text-stone-600 dark:text-stone-300">Real published work, from the Crossref index. Read a source before you cite it.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-stone-500 hover:bg-[#F3EAFF] dark:text-stone-400 dark:hover:bg-stone-800">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>

        <div className="flex flex-col gap-3 px-5 pb-3 pt-4">
          {claim && (
            <p className="m-0 rounded-xl bg-[#F7F1FF] px-3 py-2 text-[13.5px] font-bold italic leading-[1.45] text-[#5B2491] dark:bg-stone-800 dark:text-[#C9A0F0]"><span className="line-clamp-2">&ldquo;{claim}&rdquo;</span></p>
          )}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (query.trim().length >= 3) void search(query.trim()); }}>
            <label htmlFor="sources-query" className="sr-only">Search words</label>
            <input id="sources-query" type="text" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={200} placeholder="Search words, for example: Macbeth ambition" className="min-h-[46px] min-w-0 flex-1 rounded-[14px] border-2 border-[#DCC3F6] bg-[#FBF8FF] px-3.5 text-[15px] font-bold text-stone-900 placeholder:font-semibold placeholder:text-stone-400 focus:border-[#A560E8] focus:bg-white focus:outline-none focus:ring-4 focus:ring-[#A560E8]/20 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-50" />
            <button type="submit" disabled={loading || query.trim().length < 3} className={`${BTN_PURPLE} min-h-[46px] rounded-[14px] px-4 text-[15px]`}>Search</button>
          </form>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Citation style">
            <span className="mr-1 text-[13px] font-black text-stone-600 dark:text-stone-300">Cite in</span>
            {CITE_STYLES.map((c) => <button key={c} type="button" aria-pressed={style === c} disabled={!!existing.style && existing.style !== c} title={existing.style && existing.style !== c ? `This essay already uses ${existing.style}. Change it in Cite a source.` : undefined} onClick={() => setStyle(c)} className={`${chip(style === c)} disabled:opacity-40`}>{c}</button>)}
          </div>
        </div>

        <div className="min-h-[180px] flex-1 overflow-y-auto border-t border-[#EFE5FA] px-5 py-4 dark:border-stone-700" aria-live="polite">
          {loading ? (
            <div className="flex flex-col gap-3" aria-label="Searching">
              {[0, 1, 2].map((n) => <div key={n} className="ws-shimmer h-[92px] rounded-[18px]" style={{ animationDelay: `${n * 120}ms` }} />)}
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {results.map((f, n) => (
                <li key={f.doi} style={{ animationDelay: `${n * 50}ms` }} className="ws-rise flex flex-col gap-2 rounded-[18px] border border-[#E4D4F8] bg-white p-3.5 dark:border-stone-700 dark:bg-stone-900">
                  <p className="m-0 text-[15.5px] font-black leading-[1.35] text-stone-900 dark:text-stone-50">{f.title}</p>
                  <p className="m-0 text-[13.5px] font-bold leading-[1.4] text-stone-600 dark:text-stone-300">
                    {authorLine(f)} · {f.year}{f.container ? <> · <em>{f.container}</em></> : f.publisher ? ` · ${f.publisher}` : ''}{f.cited > 0 ? ` · cited by ${f.cited.toLocaleString('en-US')}` : ''}
                  </p>
                  {f.abstract && (
                    <p className={`m-0 text-[13.5px] font-semibold leading-[1.45] text-stone-600 dark:text-stone-300 ${openAbstract === f.doi ? '' : 'line-clamp-2'}`}>
                      {f.abstract}{' '}
                      {openAbstract !== f.doi && <button type="button" onClick={() => setOpenAbstract(f.doi)} className="font-black text-[#7733B5] underline dark:text-[#C9A0F0]">more</button>}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <button type="button" onClick={() => cite(f)} className={`${BTN_GREEN} min-h-[44px] rounded-xl px-4 text-[14.5px]`}>Cite in {style}</button>
                    <a href={f.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center gap-1.5 text-[14px] font-black text-[#7733B5] underline underline-offset-2 dark:text-[#C9A0F0]">
                      Read it first
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M7 17L17 7M9 7h8v8" /></svg>
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {error && !loading && <p role="alert" className="m-0 mt-1 rounded-[14px] border border-[#F3D9A8] bg-[#FFF4E5] px-3.5 py-2.5 text-[14px] font-extrabold leading-snug text-[#9A3412]">{error}</p>}
        </div>

        <p className="m-0 border-t border-[#EFE5FA] bg-[#FBF8FF] px-5 py-3 text-[12.5px] font-bold leading-[1.4] text-stone-500 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-400">
          The citation goes at your cursor and the reference joins your list. Quoting directly? Add the page number with Cite a source in the toolbar.
        </p>
      </div>
    </div>
  );
}

/* ── Next-sentence suggestions ──────────────────────────────────── */
export interface SuggestState { on: boolean; setOn: (v: boolean) => void; left: number | null; limit: number | null; monthLeft: number | null; monthLimit: number | null; paid: boolean | null }

export function useGhostSuggest({ editor, plan, enabled }: { editor: Editor | null; plan: EssayPlan | null; enabled: boolean }): SuggestState {
  const [on, setOnState] = useState(() => { try { return localStorage.getItem(SUGGEST_KEY) !== 'off'; } catch { return true; } });
  const [left, setLeft] = useState<number | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [monthLeft, setMonthLeft] = useState<number | null>(null);
  const [monthLimit, setMonthLimit] = useState<number | null>(null);
  const [paid, setPaid] = useState<boolean | null>(null);
  const planRef = useRef(plan);
  planRef.current = plan;
  const counted = useRef(false);

  const setOn = useCallback((v: boolean) => {
    setOnState(v);
    try { localStorage.setItem(SUGGEST_KEY, v ? 'on' : 'off'); } catch { /* noop */ }
  }, []);

  useEffect(() => {
    let alive = true;
    fetchWritingUsage().then((u) => {
      if (!alive) return;
      setPaid(u.paid);
      if (typeof u.suggestsLeft === 'number') setLeft(u.suggestsLeft);
      if (typeof u.suggestsLimit === 'number') setLimit(u.suggestsLimit);
      setMonthLeft(u.suggestsMonthLeft ?? null);
      setMonthLimit(u.suggestsMonthLimit ?? null);
    }).catch(() => { /* the count stays hidden */ });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.registerPlugin(
      ghostPlugin(() => {
        if (counted.current) return;
        counted.current = true;
        trackEvent('writer_suggestion_accepted', {});
      }),
      // First in line, so Tab takes the suggestion before anything else sees it.
      (plugin, plugins) => [plugin, ...plugins],
    );
    return () => { if (!editor.isDestroyed) editor.unregisterPlugin(ghostKey); };
  }, [editor]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (!enabled || !on) {
      if (ghostKey.getState(editor.state)) editor.view.dispatch(editor.state.tr.setMeta(ghostKey, null));
      return;
    }
    let timer = 0;
    let ctrl: AbortController | null = null;
    let lastAt = 0;
    let lastBefore = '';
    let exhausted = false;
    const stop = () => { window.clearTimeout(timer); ctrl?.abort(); ctrl = null; };

    const fire = async () => {
      if (exhausted || editor.isDestroyed || !editor.isFocused || document.hidden) return;
      const state = editor.state;
      const sel = state.selection;
      if (!sel.empty) return;
      const $p = sel.$from;
      // Only at the end of a top-level paragraph: never mid-sentence edits, headings, tables or lists.
      if ($p.depth !== 1 || $p.parent.type.name !== 'paragraph' || $p.parentOffset !== $p.parent.content.size) return;
      const refs = readReferences(editor).range;
      if (refs && sel.from >= refs.from) return;
      const para = $p.parent.textContent;
      const words = countWords(para);
      const p = planRef.current;
      if (words === 0 ? !p : words < 4) return;
      const before = state.doc.textBetween(Math.max(0, sel.from - 1500), sel.from, '\n', ' ');
      if (before === lastBefore || Date.now() - lastAt < 2500) return;
      lastBefore = before;
      lastAt = Date.now();
      let heading: string | undefined;
      let goal: string | undefined;
      if (p) {
        const live = readSections(editor, p);
        const i = live.findIndex((s) => s.headingPos !== -1 && sel.from > s.headingPos && sel.from <= s.end);
        if (i !== -1) { heading = p.sections[i].heading; goal = p.sections[i].goal; }
        // An empty line that belongs to no part of the outline has nothing to go on.
        else if (words === 0) return;
      }
      ctrl = new AbortController();
      try {
        const res = await requestSuggestion({ question: p?.question, thesis: p?.thesis, heading, goal, before }, ctrl.signal);
        setLeft(res.left);
        setLimit(res.limit);
        setMonthLeft(res.monthLeft ?? null);
        setMonthLimit(res.monthLimit ?? null);
        setPaid(res.paid);
        if (res.left <= 0) exhausted = true;
        if (!res.text || editor.isDestroyed || editor.state.doc !== state.doc || !editor.state.selection.eq(sel) || !editor.isFocused) return;
        const lead = para && !/\s$/.test(para) && !/^[.,;:!?)\]]/.test(res.text) ? ' ' : '';
        editor.view.dispatch(editor.state.tr.setMeta(ghostKey, { text: `${lead}${res.text}`, pos: sel.from }));
      } catch (e) {
        // Out for today: stop asking. Anything else (offline, cancelled) is ignored.
        if (e instanceof WritingError && /today|month/.test(e.message)) {
          exhausted = true;
          setLeft(0);
          if (/month/.test(e.message)) setMonthLeft(0);
        }
      }
    };

    const onUpdate = ({ transaction }: { transaction: { docChanged: boolean; getMeta: (key: unknown) => unknown } }) => {
      stop();
      if (!transaction.docChanged || transaction.getMeta(ghostKey) !== undefined || transaction.getMeta('paste')) return;
      timer = window.setTimeout(() => void fire(), 900);
    };
    editor.on('selectionUpdate', stop);
    editor.on('blur', stop);
    editor.on('update', onUpdate);
    return () => {
      stop();
      editor.off('selectionUpdate', stop);
      editor.off('blur', stop);
      editor.off('update', onUpdate);
    };
  }, [editor, enabled, on]);

  return { on, setOn, left, limit, monthLeft, monthLimit, paid };
}

/** One quiet line under the draft: whether suggestions are on, and how many are left today on the free plan. */
export function SuggestBar({ suggest, onUpgrade }: { suggest: SuggestState; onUpgrade: (source?: string) => void }) {
  const offer = useOfferWords();
  const out = suggest.on && suggest.left === 0;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-[#E4D4F8] bg-white px-4 py-2.5 dark:border-stone-700 dark:bg-stone-900" style={FONT}>
      <button
        type="button"
        role="switch"
        aria-checked={suggest.on}
        onClick={() => suggest.setOn(!suggest.on)}
        className="inline-flex min-h-[40px] items-center gap-2.5 text-[14px] font-black text-stone-800 dark:text-stone-100"
      >
        <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${suggest.on ? 'bg-[#58CC02]' : 'bg-stone-300 dark:bg-stone-600'}`}>
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left] ${suggest.on ? 'left-[22px]' : 'left-0.5'}`} />
        </span>
        Sentence suggestions
      </button>
      {suggest.on && !out && (
        <span className="text-[13.5px] font-bold text-stone-500 dark:text-stone-400">
          Pause while typing and the next sentence appears in grey. <kbd className="rounded-md border border-[#E4D4F8] bg-[#F3EAFF] px-1.5 py-0.5 text-[11.5px] font-black text-[#7733B5] dark:border-stone-600 dark:bg-stone-800 dark:text-[#C9A0F0]">Tab</kbd> takes it.
        </span>
      )}
      {suggest.on && suggest.paid === false && suggest.left != null && suggest.limit != null && (
        <span className="ml-auto flex items-center gap-2.5 text-[13.5px] font-extrabold text-stone-600 dark:text-stone-300">
          {out
            ? suggest.monthLeft === 0
              ? `This month's ${suggest.monthLimit} free suggestions are used.`
              : `Today's ${suggest.limit} free suggestions are used. More tomorrow.`
            : `${suggest.left} of ${suggest.limit} left today${suggest.monthLeft != null && suggest.monthLimit != null ? ` · ${suggest.monthLeft} of ${suggest.monthLimit} this month` : ''}`}
          {out && <button type="button" onClick={() => { trackEvent('upgrade_clicked', { source: 'writer_suggest' }); onUpgrade('writer_suggest'); }} className={`${BTN_GREEN} min-h-[40px] rounded-xl px-3.5 text-[13.5px]`}>{offer.cta}</button>}
        </span>
      )}
    </div>
  );
}
