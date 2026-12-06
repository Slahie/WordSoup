"""Builds public/fonts/soup-glyphs-{400,600}.woff2: a clearer 2, 5 and Z for the body font.

Pixelify Sans draws 5 almost exactly like S, and 2 and Z like each other, so "5 more seconds"
reads as "S more seconds". These three-glyph fonts sit in front of Pixelify Sans in the font
stack and replace only those characters, on the same pixel grid, widths and weights.

Run once after changing the shapes below:  pip install fonttools brotli
                                           python scripts/build-glyphs-font.py
"""
from fontTools import subset
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

SHAPES = {
    'two': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
    'five': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
    'Z': ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
}
SOURCE = 'node_modules/@fontsource/pixelify-sans/files/pixelify-sans-latin-{w}-normal.woff2'
TARGET = 'public/fonts/soup-glyphs-{w}.woff2'
FAMILY = 'Soup Glyphs'


def grid(font):
    """Pixelify Sans draws each pixel as a square slightly wider than the pitch, so neighbours
    and diagonals fuse. Its zero touches every edge of the 5x7 box that digits and capitals share: measure from that."""
    pen = RecordingPen()
    font.getGlyphSet()['zero'].draw(pen)
    points = [args[0] for op, args in pen.value if op in ('moveTo', 'lineTo')]
    xs, ys = sorted({p[0] for p in points}), sorted({p[1] for p in points})
    assert len(xs) == 6 and len(ys) == 6, 'The zero glyph no longer matches the expected pixel grid.'
    return (xs[0], (xs[3] - xs[0]) / 4, xs[2] - xs[0], xs[5]), (ys[0], (ys[3] - ys[0]) / 6, ys[2] - ys[0], ys[5])


def outline(rows, gx, gy):
    """The outline of a bitmap drawn with those fused squares, as closed loops."""
    def span(axis, i, last):
        start, pitch, size, end = axis
        a = round(start + pitch * i)
        return a, (end if i == last else a + size)

    rects = [(span(gx, c, 4), span(gy, 6 - r, 6)) for r, row in enumerate(rows) for c, ch in enumerate(row) if ch == '#']
    xs = sorted({x for (x, _) in rects for x in x})
    ys = sorted({y for (_, y) in rects for y in y})
    filled = {(i, j) for i in range(len(xs) - 1) for j in range(len(ys) - 1)
              if any(x[0] <= xs[i] and xs[i + 1] <= x[1] and y[0] <= ys[j] and ys[j + 1] <= y[1] for x, y in rects)}
    # Walk each filled cell clockwise and keep the edges that face an empty cell.
    edges = {}
    for i, j in filled:
        x0, x1, y0, y1 = xs[i], xs[i + 1], ys[j], ys[j + 1]
        for (di, dj), a, b in (((0, 1), (x0, y1), (x1, y1)), ((1, 0), (x1, y1), (x1, y0)),
                               ((0, -1), (x1, y0), (x0, y0)), ((-1, 0), (x0, y0), (x0, y1))):
            if (i + di, j + dj) not in filled:
                assert a not in edges, 'Two pixels meet only at a corner.'
                edges[a] = b
    loops = []
    while edges:
        start = point = next(iter(edges))
        loop = []
        while True:
            loop.append(point)
            point = edges.pop(point)
            if point == start:
                break
        # Drop points in the middle of a straight run.
        n = len(loop)
        loops.append([p for k, p in enumerate(loop)
                      if (p[0] - loop[k - 1][0]) * (loop[(k + 1) % n][1] - p[1]) != (p[1] - loop[k - 1][1]) * (loop[(k + 1) % n][0] - p[0])])
    return loops


for weight in (400, 600):
    font = TTFont(SOURCE.format(w=weight))
    gx, gy = grid(font)
    for name, rows in SHAPES.items():
        pen = TTGlyphPen(None)
        for loop in outline(rows, gx, gy):
            pen.moveTo(loop[0])
            for point in loop[1:]:
                pen.lineTo(point)
            pen.closePath()
        advance = font['hmtx'][name][0]
        font['glyf'][name] = pen.glyph()
        font['glyf'][name].recalcBounds(font['glyf'])
        font['hmtx'][name] = (advance, font['glyf'][name].xMin)

    options = subset.Options()
    options.layout_features = []
    options.name_IDs = [1, 2, 4, 6]
    options.notdef_outline = True
    options.drop_tables += ['STAT']
    options.flavor = 'woff2'
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=[ord(c) for c in '25Z'])
    subsetter.subset(font)
    style = 'Regular' if weight == 400 else 'SemiBold'
    names = {1: FAMILY, 2: style, 4: f'{FAMILY} {style}', 6: f'{FAMILY.replace(" ", "")}-{style}'}
    font['name'].names = [record for record in font['name'].names if record.nameID in names]
    for record in font['name'].names:
        record.string = names[record.nameID]
    font.flavor = 'woff2'
    font.save(TARGET.format(w=weight))
    print(TARGET.format(w=weight), sorted(font.getBestCmap()))
