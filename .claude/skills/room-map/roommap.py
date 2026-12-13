#!/usr/bin/env python3
"""Turn a room survey into a block-by-block floor plan, as text and as a PDF.

  roommap.py grid <name>                  print the plan and any unnamed block types
  roommap.py md <name>                    print the plan + key as markdown for the journal
  roommap.py pdf <name> [--md PAGE] [--preview PNG]
                                          draw journal/places/<name>.pdf (from PAGE's
                                          map block if given, so hand corrections count)

Inputs (repo-relative):
  data/surveys/<name>.json        the raw survey (survey.js)
  data/surveys/<name>.marks.json  optional corrections and labels:
    {
      "title": "Studio, floor three",
      "types":    {"2179": "#", "3040": "h"},      block type -> map character
      "passable": [1946],                          modded types you can walk through
      "cells":    {"-297,487": "D"},               one block -> map character
      "outside":  [[-307, 477, -303, 481]],        x1, z1, x2, z2 boxes left blank
      "legend":   {"D": "Desk", "h": "Chairs"},    key text for extra characters
      "colours":  {"h": "#5d7a3a"},                square colour for a character
      "rounded":  {"-294,487": "sw"},              a quarter-round block: its square corner
      "partial":  {"-297,486": "s"},               a thin block: a strip along that side
      "key_groups": [{"title": "Where you can be", "chars": [".", ","]}],   titled key groups (PDF)
      "key_hide":  [" ", "1"],                     key lines left off the PDF (" " = blank)
      "lines":    [[-299, 480, -296, 480]],        a railing drawn along block edges
      "posts":    [[-295.8, 480, 0.4]],            a post: centre and size in blocks
      "compass":  {"x": -306.5, "z": 477, "size": 4},   the compass rose: top-left corner, blocks across
      "pdf_notes": false,                          leave the notes off the PDF (still in the md)
      "spots":    {"S": {"label": "Roz's chair", "tag": "ROZ", "cells": ["-297,488"]}},
      "notes":    ["Chair to cue page: round the desk's east end."]
    }
"""
import html, json, os, re, shutil, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))

PASS_NAMES = {
    'air', 'wall_sign', 'standing_sign', 'lever', 'stone_button', 'wooden_button', 'torch',
    'redstone_torch', 'unlit_redstone_torch', 'redstone_wire', 'wall_banner', 'standing_banner',
    'tripwire', 'tripwire_hook', 'rail', 'golden_rail', 'detector_rail', 'activator_rail',
    'tallgrass', 'double_plant', 'red_flower', 'yellow_flower', 'snow_layer', 'carpet',
    'stone_pressure_plate', 'wooden_pressure_plate', 'light_weighted_pressure_plate',
    'heavy_weighted_pressure_plate', 'ladder', 'vine', 'flower_pot', 'skull', 'web',
}
CONTAINERS = ('chest', 'trapped_chest', 'ender_chest', 'barrel', 'shulker_box', 'hopper', 'dispenser', 'dropper')
FURNITURE = ('furnace', 'lit_furnace', 'crafting_table', 'bookshelf', 'anvil', 'enchanting_table',
             'brewing_stand', 'cauldron', 'jukebox', 'noteblock', 'beacon', 'cake', 'end_portal_frame')
RAILS = ('fence', 'cobblestone_wall', 'iron_bars')

LEGEND = {
    '.': ('#f4f1ea', 'Floor (walkable)'),
    ',': ('#c9a46a', 'Lower floor (one step down)'),
    '_': ('#a8773f', 'Step: stairs or slab (partial block)'),
    '#': ('#5b5f66', 'Wall / window / solid block'),
    '^': ('#9aa3ad', 'Head-height block in the way'),
    '=': ('#8a5a2b', 'Railing / fence'),
    '~': ('#bfe3f5', 'Opening (walk-through)'),
    'd': ('#6b8e23', 'Door or gate'),
    'b': ('#d9534f', 'Bed'),
    'c': ('#e0a030', 'Chest / container'),
    'f': ('#7a5c3e', 'Furniture'),
    '?': ('#b9a7d6', 'Modded block (unnamed)'),
}
EXTRA_COLOURS = ['#4a2f1b', '#b8864b', '#2e9d5b', '#2f7fd8', '#f0c419', '#7fd1c7', '#c2185b',
                 '#455a64', '#8d6e63', '#26a69a', '#ab47bc', '#ef6c00']
LIGHT_TEXT = set('#D')


def load(name):
    survey = json.load(open(os.path.join(ROOT, 'data/surveys', f'{name}.json')))
    mp = os.path.join(ROOT, 'data/surveys', f'{name}.marks.json')
    marks = json.load(open(mp)) if os.path.exists(mp) else {}
    return survey, marks


def known_passable():
    """Modded types the bot already walks through: the seed list in bot.js and
    the types it has learned (data/passable-types.json)."""
    found = set()
    try:
        m = re.search(r'SEED_PASSABLE_MODDED_TYPES = new Set\(\[([\d,\s]+)\]\)', open(os.path.join(ROOT, 'bot.js')).read())
        if m:
            found |= {int(t) for t in m.group(1).split(',') if t.strip()}
    except OSError:
        pass
    try:
        found |= {int(t) for t in json.load(open(os.path.join(ROOT, 'data/passable-types.json'))).get('types', {})}
    except (OSError, ValueError):
        pass
    return found


def build_grid(survey, marks):
    F = survey['floorY']
    (xa, xb), (za, zb) = survey['box']['x'], survey['box']['z']
    B = {(b['x'], b['y'], b['z']): b for b in survey['blocks']}
    types = {int(k): v for k, v in marks.get('types', {}).items()}
    passable_types = set(int(t) for t in marks.get('passable', [])) | known_passable()
    cells = dict(marks.get('cells', {}))
    for ch, spot in marks.get('spots', {}).items():
        for c in spot.get('cells', []):
            cells[c] = ch
    outside = marks.get('outside', [])
    unknown = {}

    def passable(b):
        if b['type'] in types:
            return types[b['type']] == '~'  # an opening is walk-through
        return b['type'] == 0 or b['type'] in passable_types or b['name'] in PASS_NAMES

    def is_step(b):
        n = b['name']
        return n.endswith('_stairs') or 'slab' in n

    def char_for(b, x, z):
        t, n = b['type'], b['name']
        if t in types:
            return types[t]
        if n == 'bed': return 'b'
        if n in CONTAINERS: return 'c'
        if 'door' in n or n.endswith('fence_gate'): return 'd'
        if is_step(b): return '_'
        if n.endswith(RAILS): return '='
        if n in FURNITURE: return 'f'
        if not n:
            unknown.setdefault(t, []).append((x, z))
            return '?'
        return '#'

    def cell(x, z):
        if any(a[0] <= x <= a[2] and a[1] <= z <= a[3] for a in outside):
            return ' '
        if f'{x},{z}' in cells:
            return cells[f'{x},{z}']
        b2, b1, f, h = (B.get((x, y, z)) for y in (F - 2, F - 1, F, F + 1))
        if any(b is None or b['type'] is None for b in (b2, b1, f, h)):
            return ' '
        if not passable(f) or types.get(f['type']) == '~':
            return char_for(f, x, z)
        if types.get(b1['type']) == '~' and not passable(b2):
            return '~'  # an opening one step down, such as a doorway to a lower floor
        if passable(b1) and not passable(b2):
            # Lower floor: standing one down, the head is at the floor level,
            # so a block at F + 1 is overhead, not in the way.
            return ','
        if not passable(h):
            return '^'
        if not passable(b1):
            return '_' if is_step(b1) else '.'
        if not passable(b2):
            return ','
        return ' '

    width = max(len(str(z)) for z in (za, zb))
    prefix = lambda z: f'z {str(z).rjust(width)} '
    lines = [' ' * len(prefix(za)) + ''.join(str(abs(x) % 10) for x in range(xa, xb + 1))]
    for z in range(za, zb + 1):
        lines.append(prefix(z) + ''.join(cell(x, z) for x in range(xa, xb + 1)))
    return lines, unknown


def grid_from_md(page):
    text = open(page).read()
    m = re.search(r'```\n(.*?)```', text, re.S)
    if not m:
        sys.exit(f'no map block in {page}')
    return m.group(1).rstrip('\n').splitlines()


def parse_rows(lines):
    rows = []
    for line in lines:
        m = re.match(r'^z +(-?\d+) ', line)
        if m:
            rows.append((int(m.group(1)), line[m.end():]))
    return rows


def legend_for(chars, marks):
    out, extra = {}, iter(EXTRA_COLOURS)
    spots = marks.get('spots', {})
    custom = marks.get('legend', {})
    colours = marks.get('colours', {})
    order = list(LEGEND) + sorted(custom) + list(spots)
    chars = sorted(set(chars), key=lambda c: (order.index(c) if c in order else len(order), c))
    for ch in chars:
        if ch == ' ':
            continue
        if ch in spots:
            out[ch] = (spots[ch].get('colour') or next(extra), spots[ch]['label'], spots[ch].get('tag', ch))
        elif ch in custom:
            out[ch] = (colours.get(ch) or LEGEND.get(ch, (None,))[0] or next(extra), custom[ch], '')
        elif ch in LEGEND:
            out[ch] = (LEGEND[ch][0], LEGEND[ch][1], '')
        else:
            out[ch] = (next(extra), f'"{ch}"', '')
    return out


def cmd_md(name):
    survey, marks = load(name)
    lines, unknown = build_grid(survey, marks)
    (xa, xb) = survey['box']['x']
    print(f'North is up. One character is one block at standing height (feet y {survey["floorY"]}); '
          f'the ruler gives the last digit of x, from x {xa} to x {xb}.\n')
    print('```\n' + '\n'.join(lines) + '\n```\n')
    chars = sorted({c for l in lines[1:] for c in l[len(lines[1]) - (xb - xa + 1):]})
    print('| Mark | Meaning |\n|---|---|')
    for ch, (_, label, _) in legend_for(chars, marks).items():
        print(f'| `{ch}` | {label} |')
    print('| (blank) | Outside the room, or a drop of two blocks or more |')
    if unknown:
        print('\nUnnamed block types on the map (add them to the marks file):', file=sys.stderr)
        for t, cs in sorted(unknown.items(), key=lambda kv: -len(kv[1])):
            print(f'  type {t}: {len(cs)} at {cs[:6]}{" …" if len(cs) > 6 else ""}', file=sys.stderr)


def cmd_grid(name):
    survey, marks = load(name)
    lines, unknown = build_grid(survey, marks)
    print('\n'.join(lines))
    for t, cs in sorted(unknown.items(), key=lambda kv: -len(kv[1])):
        print(f'unnamed type {t}: {len(cs)} at {cs[:6]}{" …" if len(cs) > 6 else ""}')


def chrome():
    for p in ('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              shutil.which('google-chrome') or '', shutil.which('chromium') or ''):
        if p and os.path.exists(p):
            return p
    sys.exit('no Chrome or Chromium found to print the PDF')


# Printable height of an A4 landscape page with 12 mm margins, in CSS pixels.
PAGE_H_PX = (210 - 24) / 25.4 * 96 - 30  # less a little slack, so nothing spills to a second page


def cmd_pdf(name, page=None, preview=None):
    survey, marks = load(name)
    lines = grid_from_md(page) if page else build_grid(survey, marks)[0]
    rows = parse_rows(lines)
    xa = survey['box']['x'][0]
    W = max(len(r) for _, r in rows)
    chars = sorted({c for _, r in rows for c in r})
    leg = legend_for(chars, marks)
    C, left, top = 34, 70, 90
    w, h = left + W * C + 30, top + len(rows) * C + 20
    # A plan taller than the A4 landscape page is scaled down to fit on it.
    k = min(1, PAGE_H_PX / h)
    svg = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w * k:.0f}" height="{h * k:.0f}" viewBox="0 0 {w} {h}" font-family="Helvetica, Arial">']
    title = marks.get('title', name.replace('-', ' '))
    svg.append(f'<text x="{left}" y="34" font-size="22" font-weight="bold">{html.escape(title)}: floor plan</text>')
    svg.append(f'<text x="{left}" y="58" font-size="13" fill="#555">North is up. One square = one block at standing height '
               f'(feet y {survey["floorY"]}). Surveyed {survey["at"][:10]}.</text>')
    for i in range(W):
        svg.append(f'<text x="{left + i * C + C / 2}" y="{top - 8}" font-size="10" text-anchor="middle" fill="#444">{xa + i}</text>')
    for j, (z, r) in enumerate(rows):
        y = top + j * C
        svg.append(f'<text x="{left - 8}" y="{y + C / 2 + 4}" font-size="11" text-anchor="end" fill="#444">z {z}</text>')
        for i, ch in enumerate(r.ljust(W)):
            if ch == ' ':
                continue
            fill, _, tag = leg[ch]
            x0 = left + i * C
            corner = marks.get('rounded', {}).get(f'{xa + i},{z}')
            if corner:
                # A quarter-round block: a quarter disc centred on the named
                # corner (ne, nw, se, sw), curving away from it; "se:0.5" gives
                # it a radius of half a square.
                corner, _, frac = corner.partition(':')
                r = C * float(frac or 1)
                under = leg.get('.', ('#f4f1ea',))[0]
                svg.append(f'<rect x="{x0}" y="{y}" width="{C}" height="{C}" fill="{under}" stroke="#fff" stroke-width="1"/>')
                cx = x0 + (C if 'e' in corner else 0)
                cy = y + (0 if 'n' in corner else C)
                sx, sy = (-r if 'e' in corner else r), (r if 'n' in corner else -r)
                sweep = 0 if (corner in ('ne', 'sw')) else 1
                svg.append(f'<path d="M {cx} {cy} L {cx + sx} {cy} A {r} {r} 0 0 {sweep} {cx} {cy + sy} Z" fill="{fill}"/>')
            elif marks.get('halfround', {}).get(f'{xa + i},{z}'):
                # A half-round block (a column against a wall): flat on the
                # named side (n, s, e, w), straight for half a square, then a
                # half circle filling the rest of the square.
                side = marks['halfround'][f'{xa + i},{z}']
                under = leg.get('.', ('#f4f1ea',))[0]
                h = C / 2
                svg.append(f'<rect x="{x0}" y="{y}" width="{C}" height="{C}" fill="{under}" stroke="#fff" stroke-width="1"/>')
                d = {'s': f'M {x0} {y + C} L {x0} {y + h} A {h} {h} 0 0 1 {x0 + C} {y + h} L {x0 + C} {y + C} Z',
                     'n': f'M {x0} {y} L {x0} {y + h} A {h} {h} 0 0 0 {x0 + C} {y + h} L {x0 + C} {y} Z',
                     'w': f'M {x0} {y} L {x0 + h} {y} A {h} {h} 0 0 1 {x0 + h} {y + C} L {x0} {y + C} Z',
                     'e': f'M {x0 + C} {y} L {x0 + h} {y} A {h} {h} 0 0 0 {x0 + h} {y + C} L {x0 + C} {y + C} Z'}[side]
                svg.append(f'<path d="{d}" fill="{fill}"/>')
            elif marks.get('partial', {}).get(f'{xa + i},{z}'):
                # A partial block: floor showing, with the block as a strip a
                # third of a square deep along the named side (n, s, e, w).
                # "n:0.5:h" draws the strip in h's colour, and the rest of the
                # square in this square's own colour (a spot beside furniture).
                side, frac, strip = (marks['partial'][f'{xa + i},{z}'].split(':') + ['', ''])[:3]
                under = leg.get('.', ('#f4f1ea',))[0]
                if strip and strip in leg:
                    under, fill = fill, leg[strip][0]
                svg.append(f'<rect x="{x0}" y="{y}" width="{C}" height="{C}" fill="{under}" stroke="#fff" stroke-width="1"/>')
                d = C * float(frac or 1 / 3)  # "s" = a third deep, "s:0.5" = half
                sx, sy, sw, sh = {'n': (x0, y, C, d), 's': (x0, y + C - d, C, d),
                                  'w': (x0, y, d, C), 'e': (x0 + C - d, y, d, C)}[side]
                svg.append(f'<rect x="{sx}" y="{sy}" width="{sw}" height="{sh}" fill="{fill}"/>')
            else:
                svg.append(f'<rect x="{x0}" y="{y}" width="{C}" height="{C}" fill="{fill}" stroke="#fff" stroke-width="1"/>')
            if tag:
                col = '#fff' if ch in LIGHT_TEXT or ch in marks.get('spots', {}) else '#222'
                part = marks.get('partial', {}).get(f'{xa + i},{z}', '')
                if part and len(part.split(':')) < 3:
                    col = '#222'  # the label sits on the floor part of a thin block
                fs = 13 if len(tag) <= 2 else 10
                svg.append(f'<text x="{left + i * C + C / 2}" y="{y + C / 2 + 4}" font-size="{fs}" font-weight="bold" '
                           f'text-anchor="middle" fill="{col}">{html.escape(tag)}</text>')
    # Railings and posts, in block coordinates (a cell's north-west corner is
    # its x, z): "lines" are [x1, z1, x2, z2], "posts" are [x, z, size] centres.
    px = lambda X: left + (X - xa) * C
    pz = lambda Z: top + (Z - rows[0][0]) * C
    for x1, z1, x2, z2 in marks.get('lines', []):
        svg.append(f'<line x1="{px(x1)}" y1="{pz(z1)}" x2="{px(x2)}" y2="{pz(z2)}" stroke="#333" stroke-width="3"/>')
    for x, z, size in marks.get('posts', []):
        h = size * C / 2
        svg.append(f'<rect x="{px(x) - h}" y="{pz(z) - h}" width="{2 * h}" height="{2 * h}" fill="#333"/>')
    # The compass rose image, placed in block coordinates: its top-left
    # corner at (x, z) and "size" blocks across, usually in a blank corner.
    rose = marks.get('compass')
    rose_png = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'compass.png')
    if rose and os.path.exists(rose_png):
        import base64
        data = base64.b64encode(open(rose_png, 'rb').read()).decode()
        side = rose.get('size', 4) * C
        svg.append(f'<image x="{px(rose["x"])}" y="{pz(rose["z"])}" width="{side}" height="{side}" '
                   f'href="data:image/png;base64,{data}"/>')
    svg.append('</svg>')
    row = lambda c, l: f'<div class="k"><span style="background:{c}"></span>{html.escape(l)}</div>'
    hidden = set(marks.get('key_hide', []))
    groups = marks.get('key_groups')
    if groups:
        # Key lines in titled groups; characters no group names go last.
        named = {c for g in groups for c in g['chars']}
        key = ''
        for g in groups + [{'title': 'Other', 'chars': [c for c in leg if c not in named]}]:
            lines = ''.join(row(leg[c][0], leg[c][1]) for c in g['chars'] if c in leg and c not in hidden)
            if lines:
                key += f'<div class="grp"><h4>{html.escape(g["title"])}</h4>{lines}</div>'
    else:
        key = ''.join(row(c, l) for ch, (c, l, _) in leg.items() if ch not in hidden)
    if ' ' not in hidden:
        key += row('#fff', 'Blank: outside the room, or a drop')
    notes = '' if marks.get('pdf_notes') is False else ''.join(f'<li>{html.escape(n)}</li>' for n in marks.get('notes', []))
    # With no notes beside it, the key is set as a column from the title to the
    # map's bottom edge: "Key" sits on the title's baseline (y 34, so the top
    # pad is 34 less a 22px line's ascent) and its last line ends on the map's
    # bottom wall, with the groups spread evenly between.
    fit = '' if notes else (f'.leg {{ box-sizing: border-box; height: {(top + len(rows) * C) * k:.0f}px; padding-top: 17px; '
                            'display: flex; flex-direction: column; justify-content: space-between; }\n'
                            '.leg h3 { font-size: 22px; line-height: 22px; margin: 0 !important; }\n'
                            '.grp .k:last-child { margin-bottom: 0; }\n')
    doc = f'''<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page {{ size: A4 landscape; margin: 12mm; }}
body {{ font-family: Helvetica, Arial; margin: 0; }}
.wrap {{ display: flex; gap: 18px; align-items: flex-start; }}
.leg {{ font-size: 12px; min-width: 240px; }}
.k {{ display: flex; align-items: center; margin: 3px 0; }}
.k span {{ display: inline-block; flex: none; width: 16px; height: 16px; margin-right: 8px; border: 1px solid #999; }}
h4 {{ margin: 0 0 4px; }}
{fit}
ul {{ font-size: 12px; padding-left: 18px; }}
</style></head><body><div class="wrap"><div>{''.join(svg)}</div><div class="leg">
<h3 style="margin:6px 0">Key</h3>{key}{f'<h3 style="margin:12px 0 4px">Getting around</h3><ul>{notes}</ul>' if notes else ''}
</div></div></body></html>'''
    tmp = tempfile.NamedTemporaryFile('w', suffix='.html', delete=False)
    tmp.write(doc); tmp.close()
    out = os.path.join(ROOT, 'journal/places', f'{name}.pdf')
    run = lambda *a: subprocess.run([chrome(), '--headless', '--disable-gpu', *a, f'file://{tmp.name}'],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    run('--no-pdf-header-footer', f'--print-to-pdf={out}')
    print(os.path.relpath(out))
    if preview:
        # The preview is the PDF page itself, rendered by macOS sips, so it
        # shows exactly what was printed; a browser screenshot where sips is missing.
        if shutil.which('sips'):
            subprocess.run(['sips', '-s', 'format', 'png', out, '--out', preview],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            run(f'--screenshot={preview}', f'--window-size={max(1100, w + 420)},{h + 40}')
        print(preview)
    os.unlink(tmp.name)


if __name__ == '__main__':
    a = sys.argv[1:]
    if len(a) < 2 or a[0] not in ('grid', 'md', 'pdf'):
        sys.exit(__doc__)
    if a[0] == 'grid': cmd_grid(a[1])
    elif a[0] == 'md': cmd_md(a[1])
    else:
        opt = lambda k: a[a.index(k) + 1] if k in a else None
        page = opt('--md')
        cmd_pdf(a[1], os.path.join(ROOT, page) if page and not os.path.isabs(page) else page, opt('--preview'))
