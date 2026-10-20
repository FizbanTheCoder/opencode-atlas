/** Pixel-art logo of Hall of Trials (castle gate) (same 16x16 grid as docs/assets/hall-of-trials.svg and app/icon.svg). */
const GRID = [
  '..SGGGG.........',
  '..SGGG..........',
  '..SGG...........',
  'S.S.S......S.S.S',
  'SSSSS......SSSSS',
  'SSSSSS.S.S.SSSSS',
  'SSSSSSSSSSSSSSSS',
  'SSDSSSSSSSSSSDSS',
  'SSSSSSSSSSSSSSSS',
  'SSSSSSSCCSSSSSSS',
  'SSSSSSCCCCSSSSSS',
  'SSGSSSCCCCSSSGSS',
  'SSGSSSCCCCSSSGSS',
  'SSSSSSCCCCSSSSSS',
  'DDDDDDDDDDDDDDDD',
  'DDDDDDDDDDDDDDDD',
];
const COLORS: Record<string, string> = { G: '#fbbf24', S: '#94a3b8', D: '#475569', C: '#38bdf8' };

export default function HallLogo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" role="img" aria-label="Hall of Trials">
      {GRID.flatMap((row, y) =>
        [...row].map((c, x) => (COLORS[c] ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={COLORS[c]} /> : null)),
      )}
    </svg>
  );
}
