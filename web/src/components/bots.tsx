import type { Job } from './desk-state';

/* TradingLab's own characters: a small candle with a wick and legs, dressed for its job. Drawn on a 24 by 24 grid. */
type Px = [x: number, y: number, w: number, h: number, c: string];
const [SKIN, SHADE, INK, WHITE] = ['#8ea6ff', '#6f86e6', '#141a33', '#f4f7ff'];
const BODY: Px[] = [
  [11, 1, 2, 4, SHADE],
  [6, 5, 12, 1, SKIN],
  [5, 6, 14, 12, SKIN],
  [5, 16, 14, 2, SHADE],
  [3, 10, 2, 4, SKIN],
  [19, 10, 2, 4, SKIN],
  [7, 18, 3, 4, SHADE],
  [14, 18, 3, 4, SHADE],
];
const EYES: Px[] = [
  [8, 9, 2, 3, INK],
  [14, 9, 2, 3, INK],
];
const GLASSES = (c: string): Px[] => [
  [6, 8, 5, 5, c],
  [13, 8, 5, 5, c],
  [11, 9, 2, 1, c],
  [7, 9, 3, 3, WHITE],
  [14, 9, 3, 3, WHITE],
  [8, 10, 1, 2, INK],
  [15, 10, 1, 2, INK],
];
const KIT: Record<Job, Px[]> = {
  // a wide hat and a magnifying glass
  scanner: [
    ...EYES,
    [3, 5, 18, 1, '#7b5230'],
    [7, 1, 10, 4, '#96683f'],
    [7, 4, 10, 1, '#3f2a18'],
    [15, 13, 6, 1, '#b8c7ff'],
    [14, 14, 1, 5, '#b8c7ff'],
    [21, 14, 1, 5, '#b8c7ff'],
    [15, 19, 6, 1, '#b8c7ff'],
    [15, 14, 6, 5, '#e9f6ff'],
    [17, 15, 2, 3, '#2d7dff'],
    [21, 20, 2, 1, '#7a5cff'],
    [22, 21, 2, 2, '#7a5cff'],
  ],
  // headphones and a level meter
  volume: [
    ...EYES,
    [6, 2, 12, 2, WHITE],
    [4, 4, 2, 4, WHITE],
    [18, 4, 2, 4, WHITE],
    [3, 7, 3, 5, '#31d7c9'],
    [18, 7, 3, 5, '#31d7c9'],
    [13, 14, 10, 8, '#22304f'],
    [14, 18, 1, 3, '#37e08e'],
    [16, 16, 1, 5, '#37e08e'],
    [18, 17, 1, 4, '#ffd34d'],
    [20, 15, 1, 6, '#37e08e'],
  ],
  // a hard hat and a shield
  checker: [
    ...EYES,
    [8, 1, 8, 2, '#ffc53d'],
    [6, 3, 12, 3, '#ffc53d'],
    [4, 6, 16, 1, '#e09b14'],
    [11, 1, 2, 5, '#ffe08a'],
    [13, 13, 10, 5, WHITE],
    [14, 18, 8, 2, WHITE],
    [16, 20, 4, 2, WHITE],
    [14, 14, 8, 4, '#2d7dff'],
    [15, 18, 6, 1, '#2d7dff'],
    [17, 19, 2, 2, '#2d7dff'],
    [16, 16, 1, 1, WHITE],
    [17, 17, 1, 1, WHITE],
    [18, 16, 1, 1, WHITE],
    [19, 15, 1, 1, WHITE],
  ],
  // round glasses and a pair of scales
  sizer: [
    ...GLASSES('#ff9ec7'),
    [11, 0, 2, 5, '#ffc53d'],
    [2, 1, 20, 1, '#ffc53d'],
    [2, 2, 1, 2, '#e09b14'],
    [21, 2, 1, 2, '#e09b14'],
    [0, 4, 5, 1, '#ffc53d'],
    [1, 5, 3, 1, '#ffc53d'],
    [19, 4, 5, 1, '#ffc53d'],
    [20, 5, 3, 1, '#ffc53d'],
  ],
  // a headset and one big button
  executor: [
    ...EYES,
    [6, 2, 12, 1, '#9aa7c7'],
    [4, 3, 2, 5, '#9aa7c7'],
    [3, 8, 3, 4, '#ff5a6e'],
    [6, 13, 4, 1, '#9aa7c7'],
    [13, 13, 10, 10, '#ffc53d'],
    [14, 14, 8, 8, '#7d5410'],
    [16, 15, 4, 6, '#ff3b4e'],
    [15, 16, 6, 4, '#ff3b4e'],
    [16, 16, 2, 1, '#ffc2c8'],
  ],
  // a peaked cap and a raised hand on a red sign
  stop: [
    ...EYES,
    [7, 1, 10, 2, '#2c56d8'],
    [5, 3, 14, 3, '#2c56d8'],
    [6, 6, 12, 1, '#101a4a'],
    [11, 3, 2, 2, '#ffd34d'],
    [14, 13, 7, 9, '#ff3b4e'],
    [13, 14, 9, 7, '#ff3b4e'],
    [15, 15, 1, 3, WHITE],
    [17, 14, 1, 4, WHITE],
    [19, 15, 1, 3, WHITE],
    [15, 18, 5, 2, WHITE],
  ],
  // a crown and a bag of coins
  profit: [
    ...EYES,
    [6, 3, 12, 3, '#ffc53d'],
    [6, 1, 2, 2, '#ffc53d'],
    [11, 0, 2, 3, '#ffc53d'],
    [16, 1, 2, 2, '#ffc53d'],
    [11, 4, 2, 1, '#ff5a6e'],
    [8, 4, 1, 1, '#2d7dff'],
    [15, 4, 1, 1, '#2d7dff'],
    [16, 12, 4, 2, '#c99b57'],
    [14, 14, 8, 8, '#e9c48a'],
    [13, 16, 10, 5, '#e9c48a'],
    [16, 16, 4, 4, '#ffd34d'],
    [17, 17, 2, 2, '#b8860b'],
  ],
  // square glasses and a notebook
  logger: [
    ...GLASSES('#b0324f'),
    [12, 14, 11, 8, WHITE],
    [17, 14, 1, 8, '#a9b4cf'],
    [13, 16, 3, 1, '#7d8bb0'],
    [13, 18, 3, 1, '#7d8bb0'],
    [19, 16, 3, 1, '#7d8bb0'],
    [19, 18, 2, 1, '#37b36f'],
    [20, 11, 2, 2, '#ffc53d'],
    [19, 13, 2, 2, '#ffc53d'],
    [18, 15, 1, 1, INK],
  ],
};

export function Bot({ job, size }: { job?: Job; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} shapeRendering="crispEdges" aria-hidden className="bot">
      {[...BODY, ...(job ? KIT[job] : EYES)].map(([x, y, width, height, fill], i) => (
        <rect key={i} {...{ x, y, width, height, fill }} />
      ))}
    </svg>
  );
}
