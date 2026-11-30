// Tiny pixel-art icons drawn from ASCII grids as crisp SVG rectangles.
export const ICONS: Record<string, string[]> = {
  play: ['#....', '##...', '###..', '####.', '#####', '####.', '###..', '##...', '#....'],
  menu: ['#######', '.......', '.......', '#######', '.......', '.......', '#######'],
  pause: ['##.##', '##.##', '##.##', '##.##', '##.##', '##.##', '##.##'],
  sound: ['...#....', '..##..#.', '####.#.#', '####.#.#', '####.#.#', '..##..#.', '...#....'],
  mute: ['...#....', '..##....', '####.#.#', '####..#.', '####.#.#', '..##....', '...#....'],
  help: ['.####.', '##..##', '....##', '...##.', '..##..', '......', '..##..'],
  flame: ['...#...', '..##...', '..###..', '.#####.', '.##.##.', '###.###', '##...##', '.##.##.', '..###..'],
};

export function Icon({ name, size = 3, color = 'currentColor' }: { name: keyof typeof ICONS; size?: number; color?: string }) {
  const rows = ICONS[name];
  const w = rows[0].length, h = rows.length;
  return (
    <svg width={w * size} height={h * size} viewBox={`0 0 ${w} ${h}`} shapeRendering="crispEdges" aria-hidden="true" style={{ display: 'inline-block', verticalAlign: 'middle' }}>
      {rows.flatMap((row, y) =>
        [...row].map((c, x) => (c === '#' ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={color} /> : null)),
      )}
    </svg>
  );
}
