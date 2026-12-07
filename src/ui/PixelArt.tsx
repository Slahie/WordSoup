// Full-colour pixel art for the kitchen: each picture is a 16×16 grid, one character per pixel,
// drawn as crisp SVG rectangles. Light comes from the top left; outlines are a dark shade of the
// object's own colour rather than black, which keeps them warm.
// The croutons are 14×14 and 7×7 with no empty edge: a count beside one is set to the same height
// (see .crouton-count), which only works if the bread fills its picture.

interface Art { rows: string[]; colors: Record<string, string> }

const BREAD = { o: '#4b2713', h: '#fff3c4', l: '#f8d684', m: '#e9a94c', s: '#c47a2c', d: '#96521d', g: '#7da043' };

export const ART = {
  crouton: {
    colors: BREAD,
    rows: [
      '..oooooooooo..',
      '.ohhhhhhhhhlo.',
      'ohhllllllllllo',
      'ohllmlllgllllo',
      'ohlllllllmlllo',
      'ohlglllllllllo',
      'ollllmllllglmo',
      'olmllllllllmmo',
      'osmmmmmmmmmmso',
      'ossmsssssmssdo',
      'osssssmssssddo',
      'odssssssssdddo',
      '.oddddddddddo.',
      '..oooooooooo..',
    ],
  },
  croutonSmall: {
    colors: BREAD,
    rows: ['.ooooo.', 'ohhlllo', 'ohlgllo', 'ollllmo', 'ommmmso', 'ossmsdo', '.ooooo.'],
  },
  bowl: {
    colors: {
      o: '#3a160a', W: '#fff0d0cc', w: '#fff0d066', R: '#f2e6c9', r: '#dccba6', q: '#bba67f', a: '#b55a36', e: '#8a3f28',
      B: '#c9502a', H: '#f09a4a', p: '#f5d58b', g: '#7e9a3e',
    },
    rows: [
      '.....W....W.....',
      '......W....W....',
      '.....w....w.....',
      '................',
      '....oooooooo....',
      '..ooRRRRRRRRoo..',
      '.oRRBBHHBBBBRRo.',
      'oRRBHBBpBBgBBBRo',
      'oRRBBBpBBBBHpBRo',
      'orRRBBBBgBBBBRRo',
      'oqrRRRRRRRRRRrqo',
      '.oqrrrrrrrrrrqo.',
      '.oaaaaaaaaaeeeo.',
      '..oqrrrrrrrqqo..',
      '...ooqqqqqqoo...',
      '.....oooooo.....',
    ],
  },
  goldenLetter: {
    colors: { o: '#4a2000', h: '#fff6b0', y: '#ffc928', m: '#f09a10', s: '#b85f08', w: '#ffffff' },
    rows: [
      '.......oo.....w.',
      '......ohho...www',
      '......ohho....w.',
      '.....ohhyyo.....',
      '.....ohyyyo.....',
      '....ohhyyyyo....',
      '....ohyooyyo....',
      '...ohhyooyyyo...',
      '...ohyo..oyyo...',
      '..ohhyooooyyyo..',
      '..ohyyyyyyyymo..',
      '.ohhyyyyyyyymmo.',
      '.ohymoooooommso.',
      '.ohymo....ommso.',
      'wosssso..osssso.',
      '.oooooo..oooooo.',
    ],
  },
  flame: {
    colors: { o: '#5a1410', r: '#d83a22', a: '#ff8c2a', y: '#ffd447', w: '#fff7d0', k: '#1d1b22', G: '#77788a', g: '#4a4a58' },
    rows: [
      '........o.......',
      '.......oro......',
      '.......orro.....',
      '......orrro.....',
      '..o...orarro....',
      '.oro.orraarro...',
      '.orroorraaarro..',
      '.orrrorayyaarro.',
      '.orarrrayyyaaro.',
      '.oraarayywyyaro.',
      '.oraayyywwyyaro.',
      '.orraayywwyaaro.',
      '..orraayyyyaro..',
      '...oorraaaroo...',
      'kkkkkkkkkkkkkkkk',
      '.kGGGGGGgggggkk.',
    ],
  },
  stove: {
    colors: {
      o: '#191722', D: '#2b2a3a', m: '#43455c', l: '#646a86', h: '#959cb8',
      y: '#ffe27a', a: '#ff9a2e', r: '#d9431e', w: '#fff7d0', g: '#ffcf45', e: '#ff9a2e99',
    },
    rows: [
      '....e....e....e.',
      '...e....e....e..',
      '.oooooooooooooo.',
      'ohhhhhhhhhhhhhlo',
      'olllllllllllmmDo',
      '.oooooooooooooo.',
      '.ohlgmmgmmgmmDo.',
      '.olmmmmmmmmmmDo.',
      '.oloooooooooomo.',
      '.olorrayyarromo.',
      '.olorayywyaromo.',
      '.oloaaywwyaaomo.',
      '.oloooooooooomo.',
      '.olmmmmmmmmmDDo.',
      '.oooooooooooooo.',
      '..oo........oo..',
    ],
  },
  salt: {
    colors: {
      o: '#262833', h: '#f4f6ff', l: '#c9cede', m: '#9aa0b6', d: '#6a7088', k: '#262833',
      G: '#e4f6fb', g: '#8fb9c9', b: '#648fa3', W: '#ffffff', w: '#e8e4da', s: '#c3bcb0',
    },
    rows: [
      '.....oooooo.....',
      '....ohhllmmo....',
      '...ohklkmkmdo...',
      '...ohllmmmmdo...',
      '...oddddddddo...',
      '....oooooooo....',
      '...ogGGgggggo...',
      '..ogGggggggbbo..',
      '..ogGggggggbbo..',
      '..oGWWwWWwwsso..',
      '..oWWWWWWWwwso..',
      '..oWWWWWWWwwso..',
      '..oWWWWWWwwsso..',
      '..oWWWWWwwwsso..',
      '..osssssssssso..',
      '...oooooooooo...',
    ],
  },
  pepper: {
    colors: { o: '#3d0d0c', h: '#ff8f6b', r: '#e0301e', d: '#9c1a16', G: '#8fc04a', g: '#4f7f2a' },
    rows: [
      '..........ogo...',
      '.........ogGo...',
      '........ogGo....',
      '......oogGgoo...',
      '.....oGGgGGggo..',
      '.....ohrggrrdo..',
      '.....ohhrrrrdo..',
      '....ohhrrrrrdo..',
      '....ohrrrrrddo..',
      '...ohhrrrrrdo...',
      '..ohhrrrrrddo...',
      '..ohrrrrrddo....',
      '.ohrrrrdddo.....',
      'ohrrrdddoo......',
      'orrdddoo........',
      '.ooooo..........',
    ],
  },
} satisfies Record<string, Art>;

export type ArtName = keyof typeof ART;

/** One picture, `scale` CSS pixels per art pixel. Decorative: label it where it stands alone. */
export function PixelArt({ name, scale = 3, className }: { name: ArtName; scale?: number; className?: string }) {
  const { rows, colors }: Art = ART[name];
  const w = rows[0].length, h = rows.length;
  // One rectangle per run of the same colour keeps the picture to a few dozen nodes.
  const runs = rows.flatMap((row, y) => {
    const out = [];
    for (let x = 0, end = 0; x < w; x = end) {
      end = x + 1;
      while (end < w && row[end] === row[x]) end++;
      if (colors[row[x]]) out.push(<rect key={`${x}-${y}`} x={x} y={y} width={end - x} height={1} fill={colors[row[x]]} />);
    }
    return out;
  });
  return (
    <svg className={className ? `pixel-art ${className}` : 'pixel-art'} width={w * scale} height={h * scale} viewBox={`0 0 ${w} ${h}`}
      shapeRendering="crispEdges" aria-hidden="true">
      {runs}
    </svg>
  );
}
