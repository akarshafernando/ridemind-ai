import {
  createEmbedding,
  EMBEDDING_DIMENSIONS,
  parseMemoryScope,
  vectorLiteral,
} from '../src/memory';

describe('memory embeddings and scope parsing', () => {
  it('is deterministic and normalised', () => {
    const first = createEmbedding('Taxi fare anomaly near Times Square 2015');
    const second = createEmbedding('Taxi fare anomaly near Times Square 2015');
    expect(first).toEqual(second);
    expect(first).toHaveLength(EMBEDDING_DIMENSIONS);
    const norm = Math.sqrt(first.reduce((sum, value) => sum + value * value, 0));
    expect(norm).toBeCloseTo(1, 3);
  });

  it('gives higher cosine similarity to related text than unrelated text', () => {
    const cosine = (a: number[], b: number[]) =>
      a.reduce((sum, value, index) => sum + value * b[index], 0);
    const reference = createEmbedding('taxi fare anomaly investigation');
    const related = createEmbedding('taxi fare anomaly investigation evidence');
    const unrelated = createEmbedding('postgres database vacuum settings');
    expect(cosine(reference, related)).toBeGreaterThan(cosine(reference, unrelated));
  });

  it('handles empty text without producing NaN', () => {
    expect(createEmbedding('!!!')).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(() => vectorLiteral(createEmbedding('taxi'))).not.toThrow();
    expect(() => vectorLiteral([])).toThrow(/32-dimensional/);
  });

  it('rejects invalid scopes and requires an id for non-global scopes', () => {
    expect(parseMemoryScope()).toEqual({ scopeType: 'global', scopeId: '' });
    expect(parseMemoryScope({ scopeType: 'tenant', scopeId: 'acme' })).toEqual({
      scopeType: 'tenant',
      scopeId: 'acme',
    });
    expect(() => parseMemoryScope({ scopeType: 'tenant' })).toThrow(/scopeId/);
    expect(() => parseMemoryScope({ scopeType: 'admin' })).toThrow(/scopeType/);
    expect(() => parseMemoryScope({ scopeId: 'bad id' })).toThrow(/scopeId/);
  });
});
