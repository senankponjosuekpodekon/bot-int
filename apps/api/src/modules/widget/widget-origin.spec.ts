import { describe, it, expect } from '@jest/globals';
import { WidgetService } from './widget.service';
describe('WidgetService origin helpers (used by the WebSocket public path)', () => {
  it('extracts the host and matches allowed domains', () => {
    expect(WidgetService.hostFromOrigin('https://shop.example.com/page')).toBe('shop.example.com');
    expect(WidgetService.hostFromOrigin(undefined)).toBe('');
    expect(WidgetService.hostFromOrigin('not a url')).toBe('');
    expect(WidgetService.isDomainAllowed(['*.example.com'], 'shop.example.com')).toBe(true);
    expect(WidgetService.isDomainAllowed(['example.com'], 'shop.example.com')).toBe(false);
    expect(WidgetService.isDomainAllowed(['example.com'], 'evil.com')).toBe(false);
  });
});
