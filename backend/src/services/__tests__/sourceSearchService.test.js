const { toSource } = require('../sourceSearchService');

const record = (over = {}) => ({
  DOI: '10.1234/abc',
  type: 'journal-article',
  title: ['Conscience in Shakespeare\'s <i>Macbeth</i>.'],
  author: [{ given: 'Terence', family: 'Hawkes' }],
  issued: { 'date-parts': [[1969, 3]] },
  'container-title': ['The Modern Language Review'],
  volume: '64',
  issue: '2',
  page: '400-401',
  publisher: 'JSTOR',
  'is-referenced-by-count': 3,
  ...over,
});

describe('toSource', () => {
  test('keeps what a reference needs and strips markup', () => {
    const s = toSource(record());
    expect(s).toMatchObject({
      doi: '10.1234/abc',
      url: 'https://doi.org/10.1234/abc',
      kind: 'journal',
      title: 'Conscience in Shakespeare\'s Macbeth',
      year: '1969',
      container: 'The Modern Language Review',
      volume: '64',
      issue: '2',
      pages: '400-401',
      cited: 3,
    });
    expect(s.authors).toEqual([{ given: 'Terence', family: 'Hawkes' }]);
  });

  test('drops records that cannot be cited', () => {
    expect(toSource(record({ author: [] }))).toBeNull();
    expect(toSource(record({ DOI: '' }))).toBeNull();
    expect(toSource(record({ issued: {} }))).toBeNull();
    expect(toSource(record({ title: ['Macbeth.'] }))).toBeNull();
    // A journal article with no journal named.
    expect(toSource(record({ 'container-title': [] }))).toBeNull();
  });

  test('a book needs no journal', () => {
    const s = toSource(record({ type: 'book', 'container-title': [], publisher: 'Cambridge University Press' }));
    expect(s.kind).toBe('book');
    expect(s.container).toBe('');
    expect(s.publisher).toBe('Cambridge University Press');
  });

  test('tidies names a publisher filed badly', () => {
    const s = toSource(record({ author: [{ family: 'Dr. Tayyeba Idrees Butt' }, { family: 'Dr Noor Islam *' }, { name: 'World Health Organization' }] }));
    expect(s.authors[0]).toEqual({ given: 'Tayyeba Idrees', family: 'Butt' });
    expect(s.authors[1]).toEqual({ given: 'Noor', family: 'Islam' });
  });
});
