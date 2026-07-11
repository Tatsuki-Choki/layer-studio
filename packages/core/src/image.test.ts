import { describe, expect, it } from 'vitest';
import { imageCoverCrop } from './image.js';

describe('imageCoverCrop', () => {
  it('crops a wide image around the selected horizontal focal point', () => {
    expect(imageCoverCrop(1600, 900, 400, 400, { focalX: 0, focalY: 0.5, zoom: 1 }))
      .toEqual({ x: 0, y: 0, width: 900, height: 900 });
    expect(imageCoverCrop(1600, 900, 400, 400, { focalX: 1, focalY: 0.5, zoom: 1 }))
      .toEqual({ x: 700, y: 0, width: 900, height: 900 });
  });

  it('applies zoom while keeping the crop inside the source', () => {
    const crop = imageCoverCrop(800, 1200, 400, 300, { focalX: 0.5, focalY: 1, zoom: 2 });
    expect(crop.width).toBeCloseTo(400);
    expect(crop.height).toBeCloseTo(300);
    expect(crop.x).toBeCloseTo(200);
    expect(crop.y).toBeCloseTo(900);
  });
});
