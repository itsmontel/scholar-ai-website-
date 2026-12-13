import { useEditor, EditorContent, Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import Highlight from '@tiptap/extension-highlight';
import { TextStyle, Color } from '@tiptap/extension-text-style';
// NOTE: @tiptap/extension-table exposes Table/TableRow/TableHeader/
// TableCell as NAMED exports (no default). Importing the table as a
// default gives `undefined` → Table.configure() throws and the whole
// editor (and Documents page) fails to mount.
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Document, Packer, Paragraph, TextRun, HeadingLevel, Table as DocxTable, TableRow as DocxTableRow, TableCell as DocxTableCell, ImageRun, WidthType, ExternalHyperlink, AlignmentType, ShadingType } from 'docx';
import { saveAs } from 'file-saver';
import { AnalyzerHighlights, setAnalyzerAnnotations, scrollToAnnotation, type AnalyzerLock } from '../documents/analyzerExtension';
import type { AnnotatorAnnotation } from '../documents/analyzerExtension';
import EditorToolbar, { EDITOR_SIZES, LINE_SPACINGS } from './EditorToolbar';
import CiteSourceModal, { CITE_STYLE_KEY } from './CiteSourceModal';
import { CiteMark, NumberedCitations, RefAttrs, printAsPdf } from './editorExtras';
import { isCiteStyle } from '../../utils/citations';

/* ═══════════════════════════════════════════════════════════════
   WriteEditor — Word-style rich-text surface for the in-app
   writing tool. TipTap (ProseMirror) under the hood; toolbar
   styling matches the design reference: undo/redo · text-format
   dropdown · B I U S sub sup link · "comment" placeholder dot.

   Save flow:
   • parent owns the document id + title (renders the page chrome)
   • this component owns the editor state + autosave debounce
   • onSave is called with (html, text, wordCount) every ~1.2s
     after the user stops typing — parent persists to backend.

   Open flow:
   • initialHtml seeds the editor on mount; subsequent prop
     changes are ignored (editor becomes the source of truth)
     unless `key={documentId}` is used to force remount.
   ═══════════════════════════════════════════════════════════════ */

interface WriteEditorProps {
  /** HTML content to seed the editor on mount. Pass empty string for new docs. */
  initialHtml: string;
  /** Placeholder copy shown when the doc is empty. */
  placeholder?: string;
  /** Fired ~1.2s after the last keystroke with the editor's current content. */
  onSave: (payload: { html: string; text: string; wordCount: number }) => void;
  /** Optional: render extra controls in the toolbar's right side (e.g. "Analyze"). */
  toolbarRight?: React.ReactNode;
  /** Optional: tag rendered above the editor as a save-status pill. */
  saveStatus?: React.ReactNode;
  /**
   * Optional: analyzer annotations rendered as inline highlights via
   * the AnalyzerHighlights TipTap extension. Passing an empty array
   * (or undefined) clears any previous decorations.
   */
  annotations?: AnnotatorAnnotation[];
  /** Free-tier highlight gate: only show highlights in the first
   *  `annotationPreviewRatio` of the document (unused; colors are always shown).
   *  null/undefined = show all (paid). */
  annotationPreviewRatio?: number | null;
  /** Currently-highlighted annotation id (e.g. user clicked a panel card). */
  selectedAnnotationId?: string | null;
  /** Free report: plain-text offset where the open feedback ends. The text
   *  after it is blurred and `onLockSlot` gets the element to render the
   *  lock card into. null = no lock. */
  lockFrom?: number | null;
  onLockSlot?: (el: HTMLElement) => void;
  /** Fires when the user clicks a highlighted span in the editor. */
  onAnnotationClick?: (annotationId: string) => void;
  /** Fires when the cursor enters / leaves a highlighted span. Used by the parent to render a hover tooltip card. */
  onAnnotationHover?: (annotationId: string | null, rect: DOMRect | null) => void;
  /** Fires once when the editor instance is ready. Lets the parent run imperative ops (apply-revision, scroll-to). */
  onEditorReady?: (editor: Editor) => void;
  /** Leave headings out of the visible word count: in a draft started from an outline they are scaffolding, not writing. */
  skipHeadingWords?: boolean;
  /** Free-tier writing cap. null/undefined = unlimited (paid). At
   *  or above this word count, content-adding input is blocked
   *  (trim/delete still works) and an upgrade banner shows. */
  wordLimit?: number | null;
  /** Called from the upgrade banner / footer link. */
  onUpgrade?: () => void;
  /** Base filename for Word / text export (the document title). */
  exportFileName?: string;
  /** When true the host has hidden the global site header, so the
   *  sticky formatting toolbar pins to the viewport top (top-0)
   *  instead of below the header. Defaults to false (header present). */
  headerless?: boolean;
  /** The document title field, shown at the start of the document row. */
  titleSlot?: React.ReactNode;
}

/* Autosave debounce window. 1.2s was the original; bumped to 3s
   to cut save volume ~60% with no perceptible UX hit (industry
   norm: Notion ~3s, Linear ~2s, Google Docs variable up to ~5s).
   ⌘S still force-saves immediately so users who want a hard save
   never wait. */
const AUTOSAVE_DEBOUNCE_MS = 3000;

/** Strip HTML, count whitespace-separated words. */
function countWords(plainText: string): number {
  const trimmed = plainText.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

/* ─── Tiny SVG icons for the toolbar ───────────────────────── */
const Icon = {
  Undo: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-7 3.3L3 13" /></svg>),
  Redo: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M21 7v6h-6" /><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 7 3.3L21 13" /></svg>),
  T: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M5 5h14" /><path d="M12 5v14" /></svg>),
  ChevDown: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-3 h-3"><polyline points="6 9 12 15 18 9" /></svg>),
  ChevUp: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-3 h-3"><polyline points="18 15 12 9 6 15" /></svg>),
  Bold: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" /><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" /></svg>),
  Italic: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><line x1="19" y1="4" x2="10" y2="4" /><line x1="14" y1="20" x2="5" y2="20" /><line x1="15" y1="4" x2="9" y2="20" /></svg>),
  Underline: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M6 3v7a6 6 0 0 0 12 0V3" /><line x1="4" y1="21" x2="20" y2="21" /></svg>),
  Strike: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M16 4H9a3 3 0 0 0-2.83 4" /><path d="M14 12a4 4 0 0 1 0 8H6" /><line x1="4" y1="12" x2="20" y2="12" /></svg>),
  Code: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></svg>),
  Sup: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><text x="3" y="18" fontSize="14" fontFamily="serif" fontWeight="700" fill="currentColor" stroke="none">x</text><text x="13" y="11" fontSize="9" fontFamily="serif" fontWeight="700" fill="currentColor" stroke="none">2</text></svg>),
  Sub: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><text x="3" y="16" fontSize="14" fontFamily="serif" fontWeight="700" fill="currentColor" stroke="none">x</text><text x="13" y="20" fontSize="9" fontFamily="serif" fontWeight="700" fill="currentColor" stroke="none">2</text></svg>),
  Link: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></svg>),
  Comment: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><circle cx="12" cy="12" r="9" /></svg>),
  Sliders: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="14" y2="12" /><line x1="4" y1="18" x2="9" y2="18" /><circle cx="17" cy="12" r="2" /><circle cx="12" cy="18" r="2" /></svg>),
  Feedback: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>),
  FeedbackOff: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h7" /><line x1="3" y1="3" x2="21" y2="21" /></svg>),
  Download: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>),
  Font: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M4 20h6M7 4l-3 12M7 4l3 12M5 12h4M14 20l5-12 5 12M15.5 16h7" /></svg>),
  Table: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M3 10h18M3 15h18M9 4v16M15 4v16" /></svg>),
  Image: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="M21 15l-5-5L5 21" /></svg>),
  Quote: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M7 7h4v6a4 4 0 0 1-4 4M15 7h4v6a4 4 0 0 1-4 4" /></svg>),
  Cite: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z" /></svg>),
  Footnote: () => (<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4"><text x="2" y="17" fontSize="13" fontFamily="serif" fontWeight="700" fill="currentColor" stroke="none">F</text><text x="12" y="11" fontSize="9" fontFamily="serif" fontWeight="700" fill="currentColor" stroke="none">1</text></svg>),
};

/* ─── Toolbar button shells ─────────────────────────────────── */
function TBtn({
  active = false,
  disabled = false,
  onClick,
  title,
  children,
}: { active?: boolean; disabled?: boolean; onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={`inline-flex h-8 min-w-[32px] items-center justify-center rounded-lg px-1.5 transition-colors ${
        active
          ? 'bg-[#A560E8]/12 text-[#7733B5] dark:text-[#C390F2]'
          : 'text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800'
      } disabled:opacity-30 disabled:cursor-not-allowed`}
    >
      {children}
    </button>
  );
}

/* ─── Export font mapping ───────────────────────────────────────
   The editor's writing font lives only in CSS (a font-family
   *stack*), so the .docx exporter never saw it — Word then fell
   back to its built-in default (Times New Roman). Map the chosen
   stack to a single Word-native family, and the size key to
   half-points (Word measures runs in half-points). */
function cssFontToDocx(css: string): string {
  switch (css) {
    case 'Georgia, "Times New Roman", serif': return 'Georgia';
    case '"Times New Roman", Times, serif': return 'Times New Roman';
    case 'Arial, Helvetica, sans-serif': return 'Arial';
    case '"Nunito", system-ui, sans-serif': return 'Nunito';
    // Courier New and Arial are on every Mac, Windows PC and in Google Docs.
    // Consolas and Calibri only come with Microsoft Office, so a file opened
    // in Pages or Docs without them fell back to whatever the app chose.
    case 'ui-monospace, SFMono-Regular, Menlo, monospace': return 'Courier New';
    // The editor's default (Nunito) is not on most computers, so Word
    // files use the plain sans every computer has.
    default: return 'Arial';
  }
}
function sizeKeyToHalfPt(key: string): number {
  switch (key) {
    case 'xs': return 20; // 10pt
    case 'sm': return 22; // 11pt
    case 'lg': return 28; // 14pt
    case 'xl': return 32; // 16pt
    default: return 24;   // 12pt — standard academic essay size (MLA/APA/Chicago)
  }
}
// Set once at the top of every export so inlineRunsFromHtml() stamps
// every run with the editor's font + size. Per-run stamping is
// belt-and-braces: Google Docs and some viewers ignore
// <w:docDefaults>, so the document-default font alone isn't enough.
let EXPORT_FONT = 'Calibri';
let EXPORT_SIZE = 24;
// Line spacing in Word's units (240 = single).
let EXPORT_LINE = 384;

/** "#abc", "#aabbcc" or "rgb(r, g, b)" to Word's "AABBCC"; anything else is ignored. */
function cssColorToHex(v: string): string | undefined {
  const c = v.trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(c);
  if (m) return m[1].split('').map((x) => x + x).join('').toUpperCase();
  m = /^#([0-9a-f]{6})$/.exec(c);
  if (m) return m[1].toUpperCase();
  const r = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(c);
  if (r) return [r[1], r[2], r[3]].map((n) => Math.min(255, parseInt(n, 10)).toString(16).padStart(2, '0')).join('').toUpperCase();
  return undefined;
}
/** A block's text-align as Word's alignment. */
function alignOf(el: HTMLElement) {
  const a = /text-align\s*:\s*([a-z]+)/.exec((el.getAttribute('style') || '').toLowerCase())?.[1];
  return a === 'center' ? AlignmentType.CENTER : a === 'right' ? AlignmentType.RIGHT : a === 'justify' ? AlignmentType.JUSTIFIED : undefined;
}

/* ─── Export (Word / plain text) ────────────────────────────── */

// Inline (data:) image → docx ImageRun, scaled to a sane page width
// keeping aspect ratio. Remote URLs are skipped in v1.
async function imageRunFromSrc(src: string, wanted?: string | null): Promise<ImageRun | null> {
  // Accept ANY base64 image data URI (mammoth/import can emit jpeg,
  // png, gif, etc.). Unknown subtypes still embed with a png type
  // hint so the bytes make it into the .docx.
  const m = (src || '').match(/^data:image\/([a-z0-9.+-]+);base64,(.+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  const type = ext === 'jpg' || ext === 'jpeg' ? 'jpg' : ext === 'gif' ? 'gif' : ext === 'bmp' ? 'bmp' : 'png';
  // A corrupt/truncated base64 image must NOT abort the entire
  // export — skip the bad image, keep the document.
  let bytes: Uint8Array;
  try {
    const bin = atob(m[2]);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return null;
  }
  const dims = await new Promise<{ w: number; h: number }>((res) => {
    const im = new window.Image();
    im.onload = () => res({ w: im.naturalWidth || 480, h: im.naturalHeight || 320 });
    im.onerror = () => res({ w: 480, h: 320 });
    im.src = src;
  });
  const maxW = 480;
  // A picture the student resized keeps that width (up to the page width).
  const target = Math.min(maxW, parseInt(wanted || '', 10) || dims.w);
  const scale = target / dims.w;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new ImageRun({ data: bytes, type: type as any, transformation: { width: Math.round(dims.w * scale), height: Math.round(dims.h * scale) } });
}

/** How much larger than body text each heading level is, on screen and in Word. */
const HEADING_SCALE = { h1: 1.75, h2: 1.3, h3: 1.1 } as const;

// Single source of truth for the .docx document settings. BOTH the
// in-editor export and the document-card "Download" go through this
// so a Word file is never the lib's Times-New-Roman / bold-italic
// default — it always carries explicit doc defaults + heading styles
// pinned to the editor's font/size. Verified against the generated
// word/styles.xml + document.xml.
function buildDocxDocument(children: (Paragraph | DocxTable)[]) {
  const B = EXPORT_SIZE;
  return new Document({
    styles: {
      default: {
        document: {
          // Nothing is written for "not bold" or "not italic": the baseline
          // has neither, and some readers (Quick Look, older importers)
          // treat a <w:i w:val="false"/> tag as italic just for being there.
          run: { font: EXPORT_FONT, size: B },
          paragraph: { spacing: { line: EXPORT_LINE, after: 160 } },
        },
        heading1: { run: { font: EXPORT_FONT, size: Math.round(B * HEADING_SCALE.h1), bold: true, color: '1A1A1A' }, paragraph: { spacing: { before: 240, after: 100 } } },
        heading2: { run: { font: EXPORT_FONT, size: Math.round(B * HEADING_SCALE.h2), bold: true, color: '1A1A1A' }, paragraph: { spacing: { before: 220, after: 90 } } },
        heading3: { run: { font: EXPORT_FONT, size: Math.round(B * HEADING_SCALE.h3), bold: true, color: '1A1A1A' }, paragraph: { spacing: { before: 200, after: 80 } } },
      },
    },
    numbering: {
      config: [{ reference: 'ws-ol', levels: [{ level: 0, format: 'decimal', text: '%1.' }] }],
    },
    sections: [{ properties: {}, children: children.length ? children : [new Paragraph({ children: [new TextRun({ text: '', font: EXPORT_FONT, size: B })] })] }],
  });
}

// ─── HTML → docx (used by the document-card Download) ──────────────
// Mirrors blockRuns/exportDocx but walks a parsed DOM instead of a
// live TipTap doc, so a saved document can be exported as a faithful
// Word file WITHOUT mounting the editor. Reuses EXPORT_FONT/SIZE.
function inlineRunsFromHtml(
  node: Node,
  ctx: { bold?: boolean; italics?: boolean; underline?: boolean; strike?: boolean; sup?: boolean; sub?: boolean; href?: string; color?: string; shade?: string; size?: number },
): (TextRun | ExternalHyperlink)[] {
  const out: (TextRun | ExternalHyperlink)[] = [];
  node.childNodes.forEach((child) => {
    if (child.nodeType === 3 /* text */) {
      const text = child.textContent || '';
      if (!text) return;
      const run = new TextRun({
        text,
        font: EXPORT_FONT,
        size: ctx.size ?? EXPORT_SIZE,
        // Only ever switched ON. Writing "false" for each one is what made
        // some readers show plain text as italic, and it also cancelled the
        // bold of a heading's own style.
        bold: ctx.bold ? true : undefined,
        italics: ctx.italics ? true : undefined,
        underline: ctx.underline || ctx.href ? {} : undefined,
        strike: ctx.strike ? true : undefined,
        superScript: ctx.sup ? true : undefined,
        subScript: ctx.sub ? true : undefined,
        color: ctx.href ? '1155CC' : ctx.color,
        shading: ctx.shade ? { type: ShadingType.CLEAR, fill: ctx.shade, color: 'auto' } : undefined,
      });
      out.push(ctx.href ? new ExternalHyperlink({ link: ctx.href, children: [run] }) : run);
      return;
    }
    if (child.nodeType !== 1 /* element */) return;
    const el = child as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') { out.push(new TextRun({ break: 1, font: EXPORT_FONT, size: ctx.size ?? EXPORT_SIZE })); return; }
    const next = { ...ctx };
    // Tag implies bold/italic …
    if (tag === 'strong' || tag === 'b') next.bold = true;
    if (tag === 'em' || tag === 'i') next.italics = true;
    if (tag === 'u') next.underline = true;
    if (tag === 's' || tag === 'del' || tag === 'strike') next.strike = true;
    if (tag === 'sup') next.sup = true;
    if (tag === 'sub') next.sub = true;
    if (tag === 'a') next.href = el.getAttribute('href') || ctx.href;
    // … but inline style WINS. This is the real fix for "everything
    // exports bold+italic": pasting from Google Docs / Word wraps the
    // whole selection in <b style="font-weight:normal"> (and italic
    // equivalents). The tag alone said bold; the style says it's not.
    // Reading the style here cancels the fake bold/italic — and also
    // promotes genuinely-bold spans (font-weight:700) that have no <b>.
    const style = (el.getAttribute('style') || '').toLowerCase();
    const fw = /font-weight\s*:\s*([a-z0-9]+)/.exec(style)?.[1];
    if (fw) {
      if (fw === 'bold' || fw === 'bolder' || (/^\d+$/.test(fw) && parseInt(fw, 10) >= 600)) next.bold = true;
      else if (fw === 'normal' || fw === 'lighter' || (/^\d+$/.test(fw) && parseInt(fw, 10) < 600)) next.bold = false;
    }
    const fsv = /font-style\s*:\s*([a-z]+)/.exec(style)?.[1];
    if (fsv) {
      if (fsv === 'italic' || fsv === 'oblique') next.italics = true;
      else if (fsv === 'normal') next.italics = false;
    }
    if (/text-decoration[^;]*underline/.test(style)) next.underline = true;
    // Text colour, and highlight (a <mark> with its colour).
    const fg = /(?:^|;)\s*color\s*:\s*([^;]+)/.exec(style)?.[1];
    if (fg) next.color = cssColorToHex(fg) ?? next.color;
    if (tag === 'mark') {
      const bg = el.getAttribute('data-color') || /background(?:-color)?\s*:\s*([^;]+)/.exec(style)?.[1] || '#FFF1B8';
      next.shade = cssColorToHex(bg) ?? 'FFF1B8';
    }
    out.push(...inlineRunsFromHtml(el, next));
  });
  return out.length ? out : [new TextRun({ text: '', font: EXPORT_FONT, size: ctx.size ?? EXPORT_SIZE })];
}

async function htmlToDocxChildren(html: string): Promise<(Paragraph | DocxTable)[]> {
  const children: (Paragraph | DocxTable)[] = [];
  const docHtml = new DOMParser().parseFromString(html || '', 'text/html');
  const blocks = Array.from(docHtml.body.childNodes);
  const pushPara = (el: HTMLElement) =>
    children.push(new Paragraph({
      spacing: { after: 160, line: EXPORT_LINE },
      alignment: alignOf(el),
      // Reference-list entries hang: first line flush, the rest indented.
      indent: el.hasAttribute('data-ref') ? { left: 720, hanging: 720 } : undefined,
      children: inlineRunsFromHtml(el, {}),
    }));
  for (const raw of blocks) {
    if (raw.nodeType === 3) {
      const t = (raw.textContent || '').trim();
      if (t) children.push(new Paragraph({ spacing: { after: 160, line: EXPORT_LINE }, children: [new TextRun({ text: t, font: EXPORT_FONT, size: EXPORT_SIZE })] }));
      continue;
    }
    if (raw.nodeType !== 1) continue;
    const el = raw as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      children.push(new Paragraph({
        heading: tag === 'h1' ? HeadingLevel.HEADING_1 : tag === 'h2' ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
        spacing: { before: 240, after: 100 },
        alignment: alignOf(el),
        // A heading's runs carry its size and weight themselves, because
        // Google Docs and Pages do not always apply the heading style.
        children: inlineRunsFromHtml(el, { bold: true, size: Math.round(EXPORT_SIZE * HEADING_SCALE[tag as 'h1' | 'h2' | 'h3']) }),
      }));
    } else if (tag === 'ul' || tag === 'ol') {
      const ordered = tag === 'ol';
      el.querySelectorAll(':scope > li').forEach((li) =>
        children.push(new Paragraph({
          ...(ordered ? { numbering: { reference: 'ws-ol', level: 0 } } : { bullet: { level: 0 } }),
          spacing: { after: 80 },
          children: inlineRunsFromHtml(li, {}),
        })));
    } else if (tag === 'blockquote') {
      children.push(new Paragraph({ indent: { left: 480 }, spacing: { after: 120 }, children: inlineRunsFromHtml(el, {}) }));
    } else if (tag === 'table') {
      const rows: DocxTableRow[] = [];
      el.querySelectorAll(':scope > tbody > tr, :scope > tr').forEach((tr) => {
        const cells: DocxTableCell[] = [];
        tr.querySelectorAll(':scope > td, :scope > th').forEach((td) => {
          const isHeader = td.tagName.toLowerCase() === 'th';
          cells.push(new DocxTableCell({
            children: [new Paragraph({ children: inlineRunsFromHtml(td as HTMLElement, {}) })],
            shading: isHeader ? { fill: 'F3EAFF' } : undefined,
          }));
        });
        if (cells.length) rows.push(new DocxTableRow({ children: cells }));
      });
      if (rows.length) children.push(new DocxTable({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
    } else if (tag === 'img') {
      const ir = await imageRunFromSrc(el.getAttribute('src') || '', el.getAttribute('width'));
      if (ir) children.push(new Paragraph({ spacing: { before: 120, after: 160 }, children: [ir] }));
    } else if (tag === 'p' || tag === 'div') {
      const img = el.querySelector(':scope > img');
      if (img && (el.textContent || '').trim() === '') {
        const ir = await imageRunFromSrc(img.getAttribute('src') || '', img.getAttribute('width'));
        if (ir) { children.push(new Paragraph({ spacing: { before: 120, after: 160 }, children: [ir] })); continue; }
      }
      pushPara(el);
    } else {
      pushPara(el);
    }
  }
  return children;
}

/** Build + download a faithful .docx from saved HTML (no live editor). */
export async function exportHtmlAsDocx(html: string, fileBase: string, fontCss = '', sizeKey = 'base', lineHeight = 1.6) {
  EXPORT_FONT = cssFontToDocx(fontCss);
  EXPORT_SIZE = sizeKeyToHalfPt(sizeKey);
  EXPORT_LINE = Math.round(240 * lineHeight);
  const children = await htmlToDocxChildren(html);
  const blob = await Packer.toBlob(buildDocxDocument(children));
  saveAs(blob, `${(fileBase || 'document').replace(/[^\w.-]+/g, '_')}.docx`);
}

// The in-editor "Export → Word" now goes through the exact same
// HTML→docx pipeline as the document-card Download. The old path
// walked the ProseMirror doc via blockRuns(), which is what made
// every run come out bold+italic; serialising to HTML first and
// reusing inlineRunsFromHtml() (bold only inside <strong>/<b>,
// italic only inside <em>/<i>) fixes that and means there is ONE
// export code path to reason about.
async function exportDocx(editor: Editor, fileBase: string, fontCss = '', sizeKey = 'base', lineHeight = 1.6) {
  await exportHtmlAsDocx(editor.getHTML(), fileBase, fontCss, sizeKey, lineHeight);
}

function exportTxt(editor: Editor, fileBase: string) {
  const blob = new Blob([editor.getText()], { type: 'text/plain;charset=utf-8' });
  saveAs(blob, `${(fileBase || 'document').replace(/[^\w.-]+/g, '_')}.txt`);
}

function ExportMenu({ editor, fileBase, fontCss, sizeKey, lineHeight }: { editor: Editor; fileBase: string; fontCss: string; sizeKey: string; lineHeight: number }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-11 items-center gap-2 rounded-[14px] border-2 border-b-4 border-[#E4D4F8] bg-white px-3.5 text-[15px] font-black text-[#7733B5] transition-all hover:bg-[#FBF8FF] active:translate-y-0.5 active:border-b-2 dark:border-stone-700 dark:bg-stone-900 dark:text-[#C9A0F0]"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Export / download"
      >
        <Icon.Download />
        <span className="hidden sm:inline">Export</span>
        {open ? <Icon.ChevUp /> : <Icon.ChevDown />}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 mt-2 min-w-[250px] rounded-[16px] border border-[#E4D4F8] bg-white p-1.5 shadow-[0_24px_50px_-18px_rgba(42,21,64,0.5)] dark:border-stone-700 dark:bg-stone-900">
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true); setErr(null);
              try {
                await exportDocx(editor, fileBase, fontCss, sizeKey, lineHeight);
                setOpen(false);
              } catch (e) {
                console.error('[Export] docx failed', e);
                setErr('Couldn’t build the Word file. Try “Plain text” or remove a large image, then retry.');
              }
              setBusy(false);
            }}
            role="menuitem"
            className="flex min-h-[44px] w-full items-center rounded-[10px] px-3 text-left text-[15px] font-extrabold text-stone-800 hover:bg-stone-100 disabled:opacity-60 dark:text-stone-100 dark:hover:bg-stone-800"
          >
            {busy ? 'Preparing…' : 'Word (.docx)'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              try {
                const pt = EDITOR_SIZES.find((x) => x.key === sizeKey)?.pt ?? 12;
                printAsPdf(editor.getHTML(), fileBase || 'document', fontCss, pt, lineHeight);
                setOpen(false);
              } catch (e) { console.error('[Export] pdf failed', e); setErr('Couldn’t open the print view for a PDF.'); }
            }}
            className="flex min-h-[44px] w-full flex-col justify-center rounded-[10px] px-3 py-1.5 text-left hover:bg-stone-100 dark:hover:bg-stone-800"
          >
            <span className="text-[15px] font-extrabold text-stone-800 dark:text-stone-100">PDF</span>
            <span className="text-[12.5px] font-bold text-stone-500 dark:text-stone-400">Opens Print. Choose “Save as PDF”.</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => { try { exportTxt(editor, fileBase); setOpen(false); } catch (e) { console.error('[Export] txt failed', e); setErr('Couldn’t build the text file.'); } }}
            className="flex min-h-[44px] w-full items-center rounded-[10px] px-3 text-left text-[15px] font-extrabold text-stone-800 hover:bg-stone-100 dark:text-stone-100 dark:hover:bg-stone-800"
          >
            Plain text (.txt)
          </button>
          {err && (
            <p className="px-3 py-2 mt-1 text-[12px] font-bold text-[#FF4B4B] leading-snug">{err}</p>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── Table menu ────────────────────────────────────────────── */
const TABLE_GRID_ROWS = 8;
const TABLE_GRID_COLS = 10;

function TableMenu({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  // Re-derived every render (shouldRerenderOnTransaction keeps this
  // fresh as the selection moves in/out of a table).
  const inTable = editor.isActive('table');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const can = (name: string) => { try { return !!(editor.can() as any)[name]?.(); } catch { return false; } };
  const run = (fn: () => void) => { fn(); setOpen(false); };
  const item = 'w-full text-left px-3 py-1.5 text-[13px] font-medium text-stone-700 dark:text-stone-200 hover:bg-stone-100 dark:hover:bg-stone-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-2';
  const sectionLabel = 'px-3 pt-2 pb-1 text-[10px] font-extrabold uppercase tracking-[0.16em] text-stone-400';
  const insertTable = (rows: number, cols: number) =>
    run(() => editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run());

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onMouseDown={(e) => e.preventDefault()}
        className={`inline-flex h-10 items-center gap-0.5 rounded-[10px] pl-1.5 pr-1 transition-colors ${inTable ? 'bg-[#A560E8] text-white' : 'text-stone-700 hover:bg-[#EADCFB] dark:text-stone-200 dark:hover:bg-stone-700'}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Table"
        title="Table"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M3.5 10h17M3.5 15h17M10 4.5v15" /></svg>
        {open ? <Icon.ChevUp /> : <Icon.ChevDown />}
      </button>
      {open && (
        <div role="menu" className="absolute left-0 top-full z-30 mt-1 w-[244px] rounded-xl border-2 border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 shadow-[0_14px_38px_-12px_rgba(0,0,0,0.28)] py-2">
          {/* Size picker — hover to choose dimensions */}
          <p className={sectionLabel}>Insert table</p>
          <div
            className="px-3 pb-1"
            onMouseLeave={() => setHover({ r: 0, c: 0 })}
          >
            <div
              className="grid gap-[3px]"
              style={{ gridTemplateColumns: `repeat(${TABLE_GRID_COLS}, 1fr)` }}
            >
              {Array.from({ length: TABLE_GRID_ROWS * TABLE_GRID_COLS }).map((_, i) => {
                const r = Math.floor(i / TABLE_GRID_COLS) + 1;
                const c = (i % TABLE_GRID_COLS) + 1;
                const on = r <= hover.r && c <= hover.c;
                return (
                  <button
                    key={i}
                    type="button"
                    onMouseEnter={() => setHover({ r, c })}
                    onClick={() => insertTable(r, c)}
                    aria-label={`${r} by ${c} table`}
                    className={`h-[15px] w-full rounded-[3px] border transition-colors ${on ? 'bg-[#A560E8] border-[#7733B5]' : 'bg-stone-100 dark:bg-stone-800 border-stone-200 dark:border-stone-700 hover:border-[#A560E8]/50'}`}
                  />
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] font-extrabold text-stone-500 dark:text-stone-400 tabular-nums">
              {hover.r > 0 ? `${hover.r} × ${hover.c}` : 'Pick a size'}
            </p>
          </div>

          {inTable && (
            <>
              <div className="my-1.5 border-t border-stone-100 dark:border-stone-800" />
              <p className={sectionLabel}>Rows</p>
              <button type="button" disabled={!can('addRowBefore')} className={item} onClick={() => run(() => editor.chain().focus().addRowBefore().run())}>Insert row above</button>
              <button type="button" disabled={!can('addRowAfter')} className={item} onClick={() => run(() => editor.chain().focus().addRowAfter().run())}>Insert row below</button>
              <button type="button" disabled={!can('deleteRow')} className={item} onClick={() => run(() => editor.chain().focus().deleteRow().run())}>Delete row</button>

              <p className={sectionLabel}>Columns</p>
              <button type="button" disabled={!can('addColumnBefore')} className={item} onClick={() => run(() => editor.chain().focus().addColumnBefore().run())}>Insert column left</button>
              <button type="button" disabled={!can('addColumnAfter')} className={item} onClick={() => run(() => editor.chain().focus().addColumnAfter().run())}>Insert column right</button>
              <button type="button" disabled={!can('deleteColumn')} className={item} onClick={() => run(() => editor.chain().focus().deleteColumn().run())}>Delete column</button>

              <p className={sectionLabel}>Cells & headers</p>
              <button type="button" disabled={!can('mergeCells')} className={item} onClick={() => run(() => editor.chain().focus().mergeCells().run())}>Merge selected cells</button>
              <button type="button" disabled={!can('splitCell')} className={item} onClick={() => run(() => editor.chain().focus().splitCell().run())}>Split cell</button>
              <button type="button" disabled={!can('toggleHeaderRow')} className={item} onClick={() => run(() => editor.chain().focus().toggleHeaderRow().run())}>Toggle header row</button>
              <button type="button" disabled={!can('toggleHeaderColumn')} className={item} onClick={() => run(() => editor.chain().focus().toggleHeaderColumn().run())}>Toggle header column</button>

              <div className="my-1.5 border-t border-stone-100 dark:border-stone-800" />
              <button type="button" disabled={!can('deleteTable')} className={`${item} text-[#FF4B4B] hover:text-[#FF4B4B] hover:bg-[#FFE8E8] dark:hover:bg-[#FF4B4B]/10`} onClick={() => run(() => editor.chain().focus().deleteTable().run())}>Delete table</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── Main editor ───────────────────────────────────────────── */
export default function WriteEditor({
  initialHtml,
  placeholder = 'Start writing your essay…',
  onSave,
  toolbarRight,
  saveStatus,
  annotations,
  annotationPreviewRatio = null,
  selectedAnnotationId = null,
  lockFrom = null,
  onLockSlot,
  onAnnotationClick,
  onAnnotationHover,
  onEditorReady,
  skipHeadingWords = false,
  wordLimit = null,
  onUpgrade,
  exportFileName = 'document',
  headerless = false,
  titleSlot,
}: WriteEditorProps) {
  // Latest onSave kept in a ref so the debounce closure always
  // sees the freshest callback without re-creating the editor.
  const onSaveRef = useRef(onSave);
  useEffect(() => { onSaveRef.current = onSave; }, [onSave]);
  const onLockSlotRef = useRef(onLockSlot);
  onLockSlotRef.current = onLockSlot;

  // Skip the very first onUpdate call (the one fired right after
  // the editor mounts and ingests `initialHtml`) so we don't
  // autosave the same content right back to the server.
  const skipNextUpdateRef = useRef(true);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Dirty tracking so we can flush the pending autosave on exit
  // (unmount / tab close / tab hidden) instead of dropping the last
  // few seconds of typing when the debounce hasn't fired yet.
  const dirtyRef = useRef(false);
  const lastPayloadRef = useRef<{ html: string; text: string; wordCount: number } | null>(null);
  const flushSave = useCallback(() => {
    if (!dirtyRef.current || !lastPayloadRef.current) return;
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    dirtyRef.current = false;
    onSaveRef.current(lastPayloadRef.current);
  }, []);

  // Feedback marks stay visible (you can always see *where* the
  // notes are) but their interactivity — the hover tooltip and
  // click-to-open-in-panel — can be switched off so the underlined
  // text is just text you can edit without anything popping up.
  const [feedbackInteractive, setFeedbackInteractive] = useState<boolean>(() => {
    try { return localStorage.getItem('writescholar_feedback_interactive') !== 'off'; } catch { return true; }
  });
  const feedbackInteractiveRef = useRef(feedbackInteractive);
  useEffect(() => { feedbackInteractiveRef.current = feedbackInteractive; }, [feedbackInteractive]);
  // True for one tick when the selection change came from clicking a
  // mark *in the editor* (vs. a card in the side panel). Used to
  // suppress the auto-scroll so clicking to edit never yanks the
  // page to the feedback.
  const selectionFromEditorRef = useRef(false);
  const toggleFeedback = useCallback(() => {
    setFeedbackInteractive((v) => {
      const next = !v;
      try { localStorage.setItem('writescholar_feedback_interactive', next ? 'on' : 'off'); } catch { /* noop */ }
      if (!next) onAnnotationHover?.(null, null); // dismiss any open tooltip
      return next;
    });
  }, [onAnnotationHover]);

  // Wrappers handed to the extension. They respect the toggle and
  // tag editor-originated clicks so the scroll effect can ignore
  // them. The extension never consumes the click either way, so the
  // caret always lands and the text stays editable.
  const handleMarkClick = useCallback((id: string) => {
    if (!feedbackInteractiveRef.current) return;
    selectionFromEditorRef.current = true;
    onAnnotationClick?.(id);
  }, [onAnnotationClick]);
  const handleMarkHover = useCallback((id: string | null, rect: DOMRect | null) => {
    if (!feedbackInteractiveRef.current) { onAnnotationHover?.(null, null); return; }
    onAnnotationHover?.(id, rect);
  }, [onAnnotationHover]);

  // Live word count, updated on every keystroke (independent of the
  // debounced autosave) so the footer always reflects what's typed.
  const [wordCount, setWordCount] = useState(0);
  // The count shown beside the title. With skipHeadingWords it is the body only.
  const skipHeadingWordsRef = useRef(skipHeadingWords);
  skipHeadingWordsRef.current = skipHeadingWords;
  const visibleWords = (ed: Editor): number => {
    if (!skipHeadingWordsRef.current) return countWords(ed.getText());
    let n = 0;
    ed.state.doc.forEach((node) => { if (node.type.name !== 'heading') n += countWords(node.textContent); });
    return n;
  };
  // Writing font — applied to the whole editor surface and
  // remembered across sessions.
  const [editorFont, setEditorFont] = useState<string>(() => {
    try { return localStorage.getItem('writescholar_editor_font') || ''; } catch { return ''; }
  });
  const changeFont = useCallback((css: string) => {
    setEditorFont(css);
    try { localStorage.setItem('writescholar_editor_font', css); } catch { /* noop */ }
  }, []);
  // Writing size — applied to the whole editor surface (headings
  // scale proportionally) and remembered across sessions.
  const [editorFontSize, setEditorFontSize] = useState<string>(() => {
    try { return localStorage.getItem('writescholar_editor_fontsize') || 'base'; } catch { return 'base'; }
  });
  const changeFontSize = useCallback((key: string) => {
    setEditorFontSize(key);
    try { localStorage.setItem('writescholar_editor_fontsize', key); } catch { /* noop */ }
  }, []);
  // Line spacing — whole essay, remembered across sessions.
  const [lineSpacing, setLineSpacing] = useState<string>(() => {
    try { const v = localStorage.getItem('writescholar_editor_linespacing'); return LINE_SPACINGS.some((l) => l.key === v) ? (v as string) : '1.5'; } catch { return '1.5'; }
  });
  const changeLineSpacing = useCallback((key: string) => {
    setLineSpacing(key);
    try { localStorage.setItem('writescholar_editor_linespacing', key); } catch { /* noop */ }
  }, []);
  const lineHeight = LINE_SPACINGS.find((l) => l.key === lineSpacing)?.value ?? 1.6;
  // Refs so the editorProps input handlers (created once at editor
  // construction) always see the latest count + free-tier cap.
  const wordCountRef = useRef(0);
  const wordLimitRef = useRef<number | null>(wordLimit);
  useEffect(() => { wordLimitRef.current = wordLimit; }, [wordLimit]);
  const setWords = useCallback((n: number) => { wordCountRef.current = n; setWordCount(n); }, []);
  // True once a free user is at/over their writing allowance.
  const limitReached = wordLimit != null && wordCount >= wordLimit;
  // Should this content-adding input be blocked right now?
  const atCap = () => wordLimitRef.current != null && wordCountRef.current >= wordLimitRef.current;

  const editor = useEditor({
    immediatelyRender: false,
    // TipTap v3 stopped re-rendering React on every transaction by
    // default — without this the toolbar never updates with the
    // selection, so isActive('table'/'bold'/…) is stale and the
    // table row/column/delete controls stay permanently disabled.
    shouldRerenderOnTransaction: true,
    extensions: [
      StarterKit.configure({
        // StarterKit ships its own underline, but we want the
        // dedicated extension so the editor.commands API exposes
        // toggleUnderline cleanly.
        link: false,
      }),
      Underline,
      Subscript,
      Superscript,
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      RefAttrs,
      CiteMark,
      NumberedCitations,
      Link.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', class: 'text-[#A560E8] underline underline-offset-2' },
      }),
      Placeholder.configure({ placeholder, emptyEditorClass: 'is-editor-empty' }),
      // Drag a corner to resize; the picture keeps its proportions.
      Image.configure({ inline: false, allowBase64: true, HTMLAttributes: { class: 'ws-img' }, resize: { enabled: true, directions: ['top-left', 'top-right', 'bottom-left', 'bottom-right'], minWidth: 60, minHeight: 40, alwaysPreserveAspectRatio: true } }),
      Table.configure({ resizable: true, HTMLAttributes: { class: 'ws-table' } }),
      TableRow,
      TableHeader,
      TableCell,
      // AnalyzerHighlights — Phase-2 inline annotations. The
      // initial options snapshot is taken here; subsequent changes
      // are pushed via `setAnalyzerAnnotations()` in the effect
      // below so we don't have to recreate the editor each time
      // the analysis result lands.
      AnalyzerHighlights.configure({
        annotations: annotations ?? [],
        selectedAnnotationId: selectedAnnotationId ?? null,
        onAnnotationClick: handleMarkClick,
        onAnnotationHover: handleMarkHover,
        previewRatio: annotationPreviewRatio ?? null,
        onUpgrade,
        lock: lockFrom != null ? { from: lockFrom, onSlot: (el: HTMLElement) => onLockSlotRef.current?.(el) } : null,
      }),
    ],
    content: initialHtml || '',
    onCreate: ({ editor: ed }) => setWords(visibleWords(ed)),
    editorProps: {
      attributes: {
        class:
          // Tailwind typography-ish styles with brand-purple links
          // and comfortable academic-essay defaults. `min-h-[60vh]`
          // keeps the editing surface tall on every viewport.
          'prose prose-stone dark:prose-invert max-w-none focus:outline-none ' +
          'min-h-[60vh] sm:min-h-[70vh] px-6 sm:px-10 lg:px-16 py-8 sm:py-10 ' +
          'leading-relaxed [&>p]:my-3 [&>h1]:mt-6 [&>h2]:mt-5 [&>h3]:mt-4 ' +
          // Headings need their own size and weight: there is no typography
          // plugin, so without these they look like body text.
          '[&>h1]:text-[1.75em] [&>h1]:font-extrabold [&>h1]:leading-tight [&>h1]:mb-2 ' +
          '[&>h2]:text-[1.3em] [&>h2]:font-extrabold [&>h2]:leading-snug [&>h2]:mb-1 ' +
          '[&>h3]:text-[1.1em] [&>h3]:font-bold [&>h3]:mb-1 ' +
          '[&>h1]:text-stone-900 [&>h2]:text-stone-900 dark:[&>h1]:text-stone-50 dark:[&>h2]:text-stone-50 ' +
          // Lists, quotes and inline code are reset to nothing by Tailwind's
          // base styles, so a bullet list had no bullets and a quote looked
          // like a normal paragraph.
          '[&_ul]:list-disc [&_ul]:pl-7 [&_ol]:list-decimal [&_ol]:pl-7 [&_ul]:my-3 [&_ol]:my-3 [&_li]:my-1 [&_li>p]:my-0 ' +
          '[&_ul_ul]:list-[circle] [&_ol_ol]:list-[lower-alpha] ' +
          '[&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-[#C9A0F0] [&_blockquote]:pl-4 [&_blockquote]:text-stone-600 dark:[&_blockquote]:text-stone-300 ' +
          '[&_code]:rounded-md [&_code]:bg-stone-100 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:text-[0.9em] dark:[&_code]:bg-stone-800 ' +
          'text-[15px] sm:text-base text-stone-800 dark:text-stone-100',
      },
      // ── Free-tier writing cap ──────────────────────────────
      // Once a free user hits the allowance we block input that
      // ADDS content (typing, paste, drop, Enter) but never block
      // deleting/selecting/navigating — they keep their work, can
      // trim it, and can still analyze. Paid users have wordLimit
      // null so atCap() is always false (no-op).
      handleTextInput: () => atCap(),
      handlePaste: () => atCap(),
      handleDrop: () => atCap(),
      handleKeyDown: (_view, event) => {
        if (!atCap()) return false;
        // Block only content-adding keys; allow editing/navigation.
        if (event.key === 'Enter' || event.key === 'Tab') return true;
        if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) return true;
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      // Word count is live — update it every keystroke, even on the
      // skipped first update, so the footer is never stale.
      setWords(visibleWords(ed));
      if (skipNextUpdateRef.current) {
        skipNextUpdateRef.current = false;
        return;
      }
      // Mark dirty + remember the latest content so an exit (unmount
      // / tab close) can flush it even before the debounce fires.
      {
        const text = ed.getText();
        lastPayloadRef.current = { html: ed.getHTML(), text, wordCount: countWords(text) };
        dirtyRef.current = true;
      }
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        const html = ed.getHTML();
        const text = ed.getText();
        dirtyRef.current = false;
        onSaveRef.current({ html, text, wordCount: countWords(text) });
      }, AUTOSAVE_DEBOUNCE_MS);
    },
  });

  // Flush any pending autosave when the editor unmounts (e.g. "Back
  // to all documents") OR the tab is closed/hidden — never silently
  // drop the last few seconds of typing.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') flushSave(); };
    window.addEventListener('beforeunload', flushSave);
    window.addEventListener('pagehide', flushSave);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('beforeunload', flushSave);
      window.removeEventListener('pagehide', flushSave);
      document.removeEventListener('visibilitychange', onHide);
      flushSave();
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [flushSave]);

  // Hand the editor instance up so the parent can run imperative
  // ops like applyAnnotationRevision(). Fires once, when ready.
  useEffect(() => {
    if (editor && onEditorReady) onEditorReady(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // Push annotation updates into the AnalyzerHighlights plugin via
  // its meta channel — avoids tearing down + rebuilding the editor
  // whenever the parent's analysis result changes. JSON.stringify
  // is the cheap dep-equality check that covers re-orders.
  useEffect(() => {
    if (!editor) return;
    const lock: AnalyzerLock | null = lockFrom != null
      ? { from: lockFrom, onSlot: (el) => onLockSlotRef.current?.(el) }
      : null;
    setAnalyzerAnnotations(editor, annotations ?? [], selectedAnnotationId, lock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, JSON.stringify(annotations), selectedAnnotationId, lockFrom]);

  // Scroll to an annotation only when the user picked it from the
  // side panel (deliberate "take me there"). When the selection
  // came from clicking the mark in the editor, the user is already
  // there and editing — scrolling would yank the text away, so we
  // consume the one-shot flag and skip it.
  useEffect(() => {
    if (!editor || !selectedAnnotationId || !annotations) return;
    if (selectionFromEditorRef.current) {
      selectionFromEditorRef.current = false;
      return;
    }
    const target = annotations.find((a) => a.id === selectedAnnotationId);
    if (target) scrollToAnnotation(editor, target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAnnotationId]);

  // Force one save on Ctrl/Cmd+S even if the debounce hasn't fired.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!editor) return;
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        const text = editor.getText();
        dirtyRef.current = false;
        onSaveRef.current({ html: editor.getHTML(), text, wordCount: countWords(text) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editor]);

  // Image insert — read the file inline as a data URL so it persists
  // in the saved HTML with no backend change. Capped so a huge photo
  // doesn't bloat every autosave.
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const handleImageFile = useCallback((file: File) => {
    if (!editor) return;
    if (!file.type.startsWith('image/')) return;
    if (file.size > 4 * 1024 * 1024) {
      window.alert('That image is over 4MB. Please use a smaller image (or insert it by URL).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result || '');
      if (src) editor.chain().focus().setImage({ src }).run();
    };
    reader.readAsDataURL(file);
  }, [editor]);

  const [citeOpen, setCiteOpen] = useState(false);
  // The writing help rail asks for the Cite tool when it suggests backing a claim with a source.
  useEffect(() => {
    const open = () => setCiteOpen(true);
    window.addEventListener('writescholar:openCite', open);
    return () => window.removeEventListener('writescholar:openCite', open);
  }, []);

  // Footnote v1 — a superscript marker at the cursor + an
  // auto-numbered "Footnotes" list appended at the end. Numbering
  // is derived from the existing footnote lines so it survives
  // reloads. (True page-bottom footnotes need a paginated view.)
  const insertFootnote = useCallback((text: string) => {
    if (!editor || !text.trim()) return;
    const existing = (editor.getText().match(/^\[\d+\]/gm) || []).length;
    const n = existing + 1;
    editor.chain().focus().insertContent({ type: 'text', marks: [{ type: 'superscript' }], text: `[${n}]` }).run();
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const block = (n === 1 ? '<h3>Footnotes</h3>' : '') + `<p>[${n}] ${esc(text.trim())}</p>`;
    editor.chain().focus().insertContentAt(editor.state.doc.content.size, block).run();
  }, [editor]);

  if (!editor) return null;

  return (
    <div className="flex flex-col">
      {/* ─── Document row + formatting bar ───────────────────────
          Pinned while a long draft scrolls. The document row holds the
          title, save state, export and the grade button; the bar under
          it is formatting only. Pins below the global header normally,
          and to the very top when the host hides that header. */}
      <div className={`sticky ${headerless ? 'top-0' : 'top-[3.5rem] sm:top-[4.25rem]'} z-20 rounded-t-[22px] border-b border-stone-200 bg-white/95 backdrop-blur dark:border-stone-800 dark:bg-stone-900/95`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pb-2.5 pt-4 sm:px-5">
          <div className="min-w-0 flex-[1_1_220px]">{titleSlot}</div>
          {wordLimit == null && (
            <span className="shrink-0 text-[13.5px] font-extrabold tabular-nums text-stone-600 dark:text-stone-300">
              {wordCount.toLocaleString()} {wordCount === 1 ? 'word' : 'words'}
            </span>
          )}
          {saveStatus}
          {/* Feedback interaction toggle — only when there's analysis
              on the page. Off = underlines stay but nothing pops up on
              hover/click, so annotated text is just editable text. */}
          {annotations && annotations.length > 0 && (
            <TBtn
              title={feedbackInteractive ? 'Feedback popups on — click to edit freely (hide hover/click)' : 'Feedback popups off — click to turn back on'}
              active={!feedbackInteractive}
              onClick={toggleFeedback}
            >
              {feedbackInteractive ? <Icon.Feedback /> : <Icon.FeedbackOff />}
            </TBtn>
          )}
          <ExportMenu editor={editor} fileBase={exportFileName} fontCss={editorFont} sizeKey={editorFontSize} lineHeight={lineHeight} />
          {toolbarRight}
        </div>
        <EditorToolbar
          editor={editor}
          font={editorFont}
          onFont={changeFont}
          sizeKey={editorFontSize}
          onSize={changeFontSize}
          spacing={lineSpacing}
          onSpacing={changeLineSpacing}
          onPickImage={() => imageInputRef.current?.click()}
          tableMenu={<TableMenu editor={editor} />}
          onCite={() => setCiteOpen(true)}
          onFootnote={insertFootnote}
        />
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImageFile(f); e.target.value = ''; }}
        />
      </div>

      {/* ─── Free-tier writing cap banner ───────────────────────
          Shows once a free user hits the allowance. Non-blocking:
          they keep their text, can trim it, and can still analyze. */}
      {limitReached && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 px-4 sm:px-6 py-2.5 border-b-2 border-[#A560E8]/30 bg-[#F3EAFF] dark:bg-[#A560E8]/15">
          <p className="text-[12px] sm:text-[13px] font-extrabold text-[#8A48C7] dark:text-[#C9A0F0] leading-snug">
            You've reached the free {wordLimit}-word writing limit. Upgrade to keep writing this draft.
          </p>
          <button
            type="button"
            onClick={() => onUpgrade?.()}
            className="sm:ml-auto shrink-0 inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#A560E8] hover:bg-[#8A48C7] text-white text-[11px] font-extrabold uppercase tracking-wide border-2 border-b-[3px] border-[#7733B5] active:border-b-2 active:translate-y-0.5 transition-all"
          >
            Upgrade to keep writing
          </button>
        </div>
      )}

      {/* ─── Editor surface ──────────────────────────────────── */}
      <div className="bg-white dark:bg-stone-900" data-fs={editorFontSize} style={{ ...(editorFont ? { fontFamily: editorFont } : {}), ['--ws-lh' as string]: String(lineHeight) }}>
        <EditorContent editor={editor} />
      </div>

      {/* ─── Word count footer (free accounts) ───────────────────
          Shows the count against the free writing allowance. Everyone
          else sees the count in the document row. */}
      {wordLimit != null && (
        <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 px-4 sm:px-6 py-1.5 border-t border-stone-200 dark:border-stone-800 bg-white/95 dark:bg-stone-900/95 backdrop-blur">
          <span className={`text-[11px] font-extrabold tabular-nums ${limitReached ? 'text-[#8A48C7]' : wordCount >= wordLimit * 0.8 ? 'text-[#A560E8]' : 'text-stone-500 dark:text-stone-400'}`}>
            {wordCount.toLocaleString()} / {wordLimit.toLocaleString()} words
          </span>
          <span className="text-[10px] font-extrabold uppercase tracking-wide px-1.5 py-0.5 rounded bg-stone-100 dark:bg-stone-800 text-stone-500">Free</span>
          <button
            type="button"
            onClick={() => onUpgrade?.()}
            className="text-[11px] font-extrabold text-[#A560E8] hover:text-[#8A48C7] hover:underline"
          >
            Upgrade
          </button>
        </div>
      )}

      {/* Tiny scoped placeholder styling — TipTap's Placeholder
          extension just adds an `is-editor-empty` class; we hook
          the visible "ghost" text via CSS pseudo. */}
      <style>{`
        .is-editor-empty:first-child::before {
          content: attr(data-placeholder);
          float: left;
          color: rgb(168 162 158);
          pointer-events: none;
          height: 0;
        }
        /* Writing size — the descendant selector (specificity 0,2,0)
           wins over the editor root's text-[15px]/sm:text-base
           utilities (0,1,0). Headings are em-based so they scale
           proportionally. */
        [data-fs="xs"]   .ProseMirror { font-size: 13.3px; }
        [data-fs="sm"]   .ProseMirror { font-size: 14.7px; }
        [data-fs="base"] .ProseMirror { font-size: 16px; }
        [data-fs="lg"]   .ProseMirror { font-size: 18.7px; }
        [data-fs="xl"]   .ProseMirror { font-size: 21.3px; }

        /* Line spacing for body text; headings keep their own tighter leading. */
        .ProseMirror p, .ProseMirror li, .ProseMirror blockquote { line-height: var(--ws-lh, 1.6); }

        /* Reference list: each entry hangs (first line flush, the rest indented). */
        .ProseMirror p[data-ref] { padding-left: 2em; text-indent: -2em; }
        .ProseMirror mark { border-radius: 3px; padding: 0.05em 0; color: inherit; }

        /* Tables */
        .ProseMirror table { border-collapse: collapse; width: 100%; margin: 1rem 0; overflow: hidden; table-layout: fixed; }
        .ProseMirror td, .ProseMirror th { border: 1px solid rgb(214 211 209); padding: 6px 10px; vertical-align: top; position: relative; min-width: 3rem; }
        .dark .ProseMirror td, .dark .ProseMirror th { border-color: rgb(68 64 60); }
        .ProseMirror th { background: #F3EAFF; font-weight: 800; text-align: left; }
        .dark .ProseMirror th { background: rgba(165,96,232,0.15); }
        .ProseMirror .selectedCell:after { content: ''; position: absolute; inset: 0; background: rgba(165,96,232,0.12); pointer-events: none; }
        .ProseMirror .column-resize-handle { position: absolute; right: -2px; top: 0; bottom: 0; width: 4px; background: #A560E8; cursor: col-resize; }
        .ProseMirror .tableWrapper { overflow-x: auto; }

        /* Images */
        .ProseMirror img.ws-img { max-width: 100%; height: auto; border-radius: 12px; margin: 0.75rem auto; display: block; }
        .ProseMirror img.ws-img.ProseMirror-selectednode { outline: 3px solid rgba(165,96,232,0.6); outline-offset: 2px; }

        /* Resizable images: click a picture, then drag a corner dot. */
        .ProseMirror [data-resize-container] { display: flex; justify-content: center; margin: 0.75rem 0; }
        .ProseMirror [data-resize-wrapper] { position: relative; max-width: 100%; line-height: 0; }
        .ProseMirror [data-resize-wrapper] img.ws-img { margin: 0; max-width: 100%; }
        .ProseMirror [data-resize-container].ProseMirror-selectednode [data-resize-wrapper] { outline: 3px solid rgba(165,96,232,0.6); outline-offset: 2px; border-radius: 12px; }
        .ProseMirror [data-resize-handle] { width: 16px; height: 16px; border-radius: 50%; background: #A560E8; border: 3px solid #fff; box-shadow: 0 1px 4px rgba(42,21,64,0.45); opacity: 0; transition: opacity 0.12s; z-index: 2; touch-action: none; }
        .ProseMirror [data-resize-container]:hover [data-resize-handle],
        .ProseMirror [data-resize-container].ProseMirror-selectednode [data-resize-handle] { opacity: 1; }
        .ProseMirror [data-resize-handle="top-left"] { transform: translate(-50%, -50%); cursor: nwse-resize; }
        .ProseMirror [data-resize-handle="bottom-right"] { transform: translate(50%, 50%); cursor: nwse-resize; }
        .ProseMirror [data-resize-handle="top-right"] { transform: translate(50%, -50%); cursor: nesw-resize; }
        .ProseMirror [data-resize-handle="bottom-left"] { transform: translate(-50%, 50%); cursor: nesw-resize; }
      `}</style>

      {citeOpen && (
        <CiteSourceModal
          editor={editor}
          defaultStyle={(() => { try { const v = localStorage.getItem(CITE_STYLE_KEY); return isCiteStyle(v) ? v : 'APA'; } catch { return 'APA' as const; } })()}
          onClose={() => setCiteOpen(false)}
        />
      )}
    </div>
  );
}
