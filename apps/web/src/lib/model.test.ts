import { describe, expect, it } from 'vitest';
import { clamp, makeLayer } from './model';

describe('browser layer factory', () => {
  it('creates an editable text layer with core-compatible defaults', () => {
    const layer = makeLayer('text', { x: 24, y: 42 });
    expect(layer.type).toBe('text');
    expect(layer.x).toBe(24);
    expect(layer.y).toBe(42);
    expect(layer.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('clamps zoom values', () => {
    expect(clamp(4, 0.1, 2)).toBe(2);
    expect(clamp(0, 0.1, 2)).toBe(0.1);
  });
});
