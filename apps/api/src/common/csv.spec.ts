import { describe, it, expect } from '@jest/globals';
import { csvCell } from './csv';

describe('csvCell', () => {
  it('quotes and escapes double quotes', () => {
    expect(csvCell('a "b" c')).toBe('"a ""b"" c"');
  });
  it('neutralises spreadsheet formulas', () => {
    for (const v of ['=1+1', '+SUM(A1)', '-2', '@cmd', '\t=x']) {
      expect(csvCell(v).startsWith(`"'`)).toBe(true);
    }
  });
  it('handles null, undefined and numbers', () => {
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
    expect(csvCell(42)).toBe('"42"');
  });
});
