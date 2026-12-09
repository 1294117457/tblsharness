import { afterEach, describe, expect, it } from 'vitest';
import { computeButtonAnchor } from '../src/components/ResourcePicker';

describe('computeButtonAnchor —— 按钮屏幕锚点计算', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('根据 window 位置、浏览器工具栏高度与按钮矩形算出下方屏幕坐标', () => {
    (globalThis as { window?: unknown }).window = {
      screenX: 100,
      screenY: 40,
      outerHeight: 820,
      innerHeight: 720,
    };
    const anchor = computeButtonAnchor({
      getBoundingClientRect: () =>
        ({ left: 290, top: 8, bottom: 36, width: 28, height: 28 }) as DOMRect,
    });
    // chromeTop = max(0, 820 - 720 - 8) = 92; x = 100 + 290; y = 40 + 92 + 36 + 6
    expect(anchor).toEqual({ x: 390, y: 174 });
  });

  it('按钮尚未布局或缺少 window 时安全返回 undefined', () => {
    (globalThis as { window?: unknown }).window = {
      screenX: 0,
      screenY: 0,
      outerHeight: 0,
      innerHeight: 0,
    };
    expect(
      computeButtonAnchor({
        getBoundingClientRect: () =>
          ({ left: 0, top: 0, bottom: 0, width: 0, height: 0 }) as DOMRect,
      }),
    ).toBeUndefined();
    expect(computeButtonAnchor(null)).toBeUndefined();
  });
});
