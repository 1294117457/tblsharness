import { describe, it } from 'vitest';
import { routeOrthogonal, type Obstacle } from '../src/components/edgeRouting';

const node = (id: string, x: number, y: number, w: number, h: number) => ({ id, x, y, w, h });

describe('debug2', () => {
  it('dump', () => {
    const a = node('backend:java:PermissionServiceTest', 745.49853515625, 187.998046875, 190, 81.9921875);
    const b = node('backend:java:AgentServiceClient', 640.85009765625, 335.99609375, 190, 141.9921875);
    const obstacles: Obstacle[] = [
      { x: 640.85, y: 336, w: 190, h: 142 },
      { x: 745.5, y: 188, w: 190, h: 82 },
    ];
    const r = routeOrthogonal(a, b, 0, 'vertical', obstacles);
    console.log('d =', r.d);
    console.log('tip', JSON.stringify(r.tip), 'angle', r.angle);
  });
});
