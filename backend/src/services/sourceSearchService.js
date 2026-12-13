/**
 * Real sources for an essay, from Crossref's public index of published work.
 *
 * Nothing here is written by a language model: every title, author, year and
 * DOI comes from Crossref's record. Crossref is free and needs no key.
 */
const CROSSREF = 'https://api.crossref.org/works';
const TYPES = ['journal-article', 'book', 'monograph', 'proceedings-article'];
const FIELDS = 'DOI,title,author,issued,container-title,volume,issue,page,type,publisher,is-referenced-by-count,abstract,score';
const USER_AGENT = 'WriteScholar/1.0 (essay source search)';

const strip = (s) => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/\s+/g, ' ')
  // Markup that sat beside punctuation leaves a gap before it.
  .replace(/\s+([.,;:!?])/g, '$1')
  .trim();

/**
 * Some publishers file an author's whole name, title and all, as the family
 * name ("Dr. Tayyeba Idrees Butt", "Noor Islam *"). Titles and stray marks
 * are dropped, and a full name with no given name is split at its last word.
 */
function tidyName(given, family) {
  const bare = (t) => t.replace(/^(?:(?:dr|prof|professor|mr|mrs|ms)\.?\s+)+/i, '').replace(/[*†‡§\d]+$/g, '').replace(/\s+/g, ' ').trim();
  let g = bare(given);
  let f = bare(family);
  if (!g && /\s/.test(f) && !/,/.test(f)) {
    const parts = f.split(' ');
    f = parts.pop();
    g = parts.join(' ');
  }
  return { given: g, family: f };
}

/** One Crossref record as the fields a reference needs, or null when it is too thin to cite. */
function toSource(item) {
  const title = strip(Array.isArray(item.title) ? item.title[0] : item.title).replace(/\.$/, '');
  const authors = (Array.isArray(item.author) ? item.author : [])
    .map((a) => tidyName(strip(a.given), strip(a.family || a.name)))
    .filter((a) => a.family && a.family.length > 1)
    .slice(0, 12);
  const year = Number(item.issued?.['date-parts']?.[0]?.[0]) || 0;
  const doi = typeof item.DOI === 'string' ? item.DOI.trim() : '';
  if (!title || title.split(' ').length < 3 || authors.length === 0 || !year || !doi) return null;
  // A journal article with no journal named cannot be referenced properly.
  if (!(item.type === 'book' || item.type === 'monograph') && !strip(Array.isArray(item['container-title']) ? item['container-title'][0] : '')) return null;
  if (year > new Date().getFullYear() + 1 || year < 1800) return null;
  const book = item.type === 'book' || item.type === 'monograph';
  const abstract = strip(item.abstract).replace(/^abstract[:.\s]*/i, '');
  return {
    doi,
    url: `https://doi.org/${doi}`,
    kind: book ? 'book' : 'journal',
    title: title.slice(0, 300),
    authors,
    year: String(year),
    container: book ? '' : strip(Array.isArray(item['container-title']) ? item['container-title'][0] : '').slice(0, 200),
    publisher: strip(item.publisher).slice(0, 120),
    volume: strip(item.volume).slice(0, 20),
    issue: strip(item.issue).slice(0, 20),
    pages: strip(item.page).slice(0, 30),
    cited: Number(item['is-referenced-by-count']) || 0,
    abstract: abstract.length > 60 ? abstract.slice(0, 420) : '',
    score: Number(item.score) || 0,
  };
}

async function crossref(query, { rows = 20, minYear = null, field = 'query.title' } = {}) {
  const filter = [`type:${TYPES.join(',type:')}`];
  if (minYear) filter.push(`from-pub-date:${Number(minYear)}`);
  const url = `${CROSSREF}?${field}=${encodeURIComponent(query.slice(0, 300))}&rows=${rows}&filter=${encodeURIComponent(filter.join(','))}&select=${FIELDS}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`Crossref answered ${res.status}`);
    const json = await res.json();
    return Array.isArray(json?.message?.items) ? json.message.items : [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Search for citable work. Several queries are run and merged; the result is
 * the most relevant records, with well-cited work nudged up so a student sees
 * sources a marker would recognise.
 */
async function searchSources(queries, { limit = 6, minYear = null } = {}) {
  const list = (Array.isArray(queries) ? queries : [queries]).map((q) => String(q || '').trim()).filter((q) => q.length >= 3).slice(0, 3);
  if (list.length === 0) return [];
  // Titles first: a search of the whole record also matches authors' names
  // (a search for Macbeth finds every Dr Macbeth). The wider search is the
  // fallback when titles alone find too little.
  let settled = await Promise.allSettled(list.map((q) => crossref(q, { minYear })));
  const found = settled.reduce((n, s) => n + (s.status === 'fulfilled' ? s.value.length : 0), 0);
  if (found < 6) {
    const wider = await Promise.allSettled(list.map((q) => crossref(q, { minYear, field: 'query.bibliographic' })));
    settled = [...settled, ...wider];
  }
  if (settled.every((s) => s.status === 'rejected')) throw new Error('The source search is not answering right now. Try again in a moment.');
  const seen = new Set();
  const out = [];
  settled.forEach((s) => {
    if (s.status !== 'fulfilled') return;
    const top = s.value.reduce((m, it) => Math.max(m, Number(it.score) || 0), 0) || 1;
    s.value.forEach((item) => {
      const src = toSource(item);
      if (!src) return;
      const key = src.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seen.has(key) || seen.has(src.doi)) return;
      seen.add(key);
      seen.add(src.doi);
      // Relevance first; citations break ties between similar matches.
      src.rank = (src.score / top) * (1 + Math.log10(1 + src.cited) / 2.5);
      out.push(src);
    });
  });
  out.sort((a, b) => b.rank - a.rank);
  return out.slice(0, limit).map(({ score, rank, ...rest }) => rest);
}

module.exports = { searchSources, toSource };
