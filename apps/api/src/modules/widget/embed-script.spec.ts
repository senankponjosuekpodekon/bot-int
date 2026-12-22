import { describe, it, expect } from '@jest/globals';
import { EMBED_SCRIPT } from './embed-script';

describe('widget embed script', () => {
  it('is syntactically valid JavaScript', () => {
    expect(() => new Function(EMBED_SCRIPT)).not.toThrow();
  });
  it('exposes accessible controls and keyboard handling', () => {
    for (const needle of ["role', 'dialog'", "aria-label', 'Fermer le chat'", "aria-live", "key === 'Escape'", "aria-expanded"]) {
      expect(EMBED_SCRIPT).toContain(needle);
    }
  });
  it('only opens http(s) product links', () => {
    expect(EMBED_SCRIPT).toContain('/^https?:\\/\\//i.test(p.url)');
  });
});
