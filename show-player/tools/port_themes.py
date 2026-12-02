# Adapts StreamScope's themes to Recital Show Player.
# Keeps each theme's colours, fonts, corner rounding and background, maps StreamScope's panels / buttons / top bar /
# fields onto the Show Player's, and drops rules aimed at parts of StreamScope the Show Player doesn't have.
import re, sys, glob, os
import tinycss2

SS = '/home/user/streamscope/web/'
SP = '/home/user/recital-show-player/show-player/app/'
OUT = SP + 'themes.css'

# every class the Show Player uses
classes = set()
css = open(SP + 'style.css').read()
classes |= set(re.findall(r'\.([a-zA-Z][\w-]*)', re.sub(r'url\([^)]*\)|\d+\.\d+', '', css)))
html = open(SP + 'index.html').read()
for m in re.findall(r'class="([^"]+)"', html): classes |= set(m.split())
js = open(SP + 'js/app.js').read()
for m in re.findall(r"class(?:Name)?:?\s*=?\s*'([^']+)'", js): classes |= set(m.split())
for m in re.findall(r"classList\.(?:add|toggle|remove)\('([\w-]+)'", js): classes.add(m)
ids = set(re.findall(r'id="([\w-]+)"', html))

# StreamScope class -> Show Player class
CMAP = {'card': 'panel', 'topbar': 'top', 'chart-title': 'label', 'kpi-label': 'label', 'health-label': 'label',
        'loud-label': 'label', 'hint': 'muted', 'optsel': None, 'badge': 'badge', 'tab': 'tab', 'tabs': 'tabs'}
# StreamScope variable -> Show Player variable
VMAP = {'--bg': '--bg', '--surface-1': '--surface', '--surface-2': '--surface-2', '--border': '--line', '--text-primary': '--ink',
        '--text-muted': '--muted', '--accent': '--accent', '--good': '--ok', '--warning': '--amber', '--critical': '--warn',
        '--font': '--f-body', '--mono': '--f-mono'}

def map_selector(sel, theme_cls, new_root):
    """Rewrites one selector (no top-level commas). Returns None if it targets something the Show Player lacks."""
    s = sel.strip()
    if not s.startswith('html.' + theme_cls): return None
    rest = s[len('html.' + theme_cls):]
    # :is(...) lists: keep the items we can map
    def fix_is(m):
        items = [x.strip() for x in m.group(2).split(',')]
        kept = [x for x in (map_simple(i) for i in items) if x]
        return f':{m.group(1)}({", ".join(kept)})' if kept else ':is(.__none__)'
    rest = re.sub(r':(is|where)\(([^()]*)\)', fix_is, rest)
    rest = map_simple(rest, keep_empty=True)
    if rest is None or '.__none__' in rest: return None
    return new_root + rest

def map_simple(s, keep_empty=False):
    if not s.strip(): return s if keep_empty else None
    if re.search(r'#[\w-]+', s):
        for i in re.findall(r'#([\w-]+)', s):
            if i not in ids: return None
    def cls(m):
        c = m.group(1)
        c2 = CMAP.get(c, c)
        if c2 is None or c2 not in classes: return '.__none__'
        return '.' + c2
    out = re.sub(r'\.([a-zA-Z][\w-]*)', cls, s)
    return None if '.__none__' in out else out

def port_rule_list(rules, theme_cls, root, out):
    for r in rules:
        if r.type == 'qualified-rule':
            prelude = tinycss2.serialize(r.prelude)
            sels = []
            depth = 0; cur = ''
            for ch in prelude:  # split at top-level commas
                if ch == '(': depth += 1
                if ch == ')': depth -= 1
                if ch == ',' and depth == 0: sels.append(cur); cur = ''
                else: cur += ch
            sels.append(cur)
            body = tinycss2.serialize(r.content).strip()
            mapped = []
            for sel in sels:
                if sel.strip() == 'html.' + theme_cls:  # the variables block: add the Show Player's names
                    decls = tinycss2.parse_declaration_list(r.content, skip_whitespace=True, skip_comments=True)
                    extra = []
                    names = {d.lower_name for d in decls if d.type == 'declaration'}
                    for d in decls:
                        if d.type == 'declaration' and d.lower_name in VMAP and VMAP[d.lower_name] != d.lower_name:  # same name in both apps: already set
                            extra.append(f'{VMAP[d.lower_name]}: var({d.lower_name});')
                    if '--font' in names: extra.append('--f-display: var(--font);')
                    if '--surface-3' in names: extra.append('--surface-2: var(--surface-3);')
                    if '--good' in names: extra.append('--go: var(--good);')
                    if '--accent' in names: extra.append('--tape-1: var(--accent);')
                    out.append(f'{root} {{\n  {body}\n  /* in the Show Player\'s names */\n  ' + '\n  '.join(extra) + '\n}')
                    continue
                m = map_selector(sel, theme_cls, root)
                if m: mapped.append(m)
            if mapped: out.append(',\n'.join(mapped) + ' {\n  ' + body + '\n}')
        elif r.type == 'at-rule':
            kw = r.lower_at_keyword
            if kw == 'keyframes':
                out.append(tinycss2.serialize([r]))
            elif kw in ('media', 'supports') and r.content:
                inner = []
                port_rule_list(tinycss2.parse_rule_list(r.content, skip_whitespace=True, skip_comments=True), theme_cls, root, inner)
                if inner: out.append(f'@{kw} {tinycss2.serialize(r.prelude).strip()} {{\n' + '\n'.join(inner) + '\n}')


def theme_vars(rules, cls_):
    v = {}
    for r in rules:
        if r.type == 'qualified-rule' and tinycss2.serialize(r.prelude).strip() == 'html.' + cls_:
            for d in tinycss2.parse_declaration_list(r.content, skip_whitespace=True, skip_comments=True):
                if d.type == 'declaration': v[d.lower_name] = tinycss2.serialize(d.value).strip()
    return v
def resolve(v, name, depth=0):
    x = v.get(name, '')
    m = re.fullmatch(r'var\((--[\w-]+)\)', x)
    return resolve(v, m.group(1), depth + 1) if m and depth < 5 else x
def lum(c):
    c = c.strip().lower()
    if re.fullmatch(r'#[0-9a-f]{3}', c): c = '#' + ''.join(ch * 2 for ch in c[1:])
    if re.fullmatch(r'#[0-9a-f]{6}([0-9a-f]{2})?', c): rgb = [int(c[i:i + 2], 16) for i in (1, 3, 5)]
    else:
        m = re.match(r'rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)', c)
        if not m: return None
        rgb = [float(x) for x in m.groups()]
    f = lambda u: (u / 255 / 12.92) if u / 255 <= .03928 else ((u / 255 + .055) / 1.055) ** 2.4
    r, g, b = map(f, rgb); return .2126 * r + .7152 * g + .0722 * b
def contrast(a, b):
    la, lb = lum(a), lum(b)
    if la is None or lb is None: return None
    hi, lo = max(la, lb), min(la, lb); return (hi + .05) / (lo + .05)
# hand-made touches for the Show Player's layout
EXTRAS = {
  'nasa': """:root[data-ui-theme="nasa"] .top :is(.brand-name, .dirty, .phones, .clock, .showname) { color: var(--na-blue); }
:root[data-ui-theme="nasa"] .top .phones { background: #fff; border-color: #c3cbe0; }""",
  'broken': """:root[data-ui-theme="broken"] .top :is(.brand, .dirty, .phones, .sys, .clock, .showname) { background: #fafafa; color: #111; padding: 2px 8px; border-radius: 2px; box-shadow: 2px 2px 0 rgba(0,0,0,.5); }
:root[data-ui-theme="broken"] .top .clock { transform: rotate(-1.5deg); }
:root[data-ui-theme="broken"] .top .phones { transform: rotate(1deg); }""",
}

# theme id -> (file, class in StreamScope, label)
THEMES = [
    ('cleardark', 'clear', 'theme-cleardark', 'Clear dark (high visibility)'),
    ('clearlight', 'clear', 'theme-clearlight', 'Clear light (high visibility)'),
    ('glass', 'glass', 'theme-glass', 'Glass'), ('rack', 'rack', 'theme-rack', 'Broadcast rack'),
    ('crimson', 'crimson', 'theme-crimson', 'Crimson houndstooth'), ('launch', 'launch', 'theme-launch', 'Launch control'),
    ('cockpit', 'cockpit', 'theme-cockpit', 'Hyperspace cockpit'), ('nasa', 'nasa', 'theme-nasa', 'NASA'),
    ('cartoon', 'cartoon', 'theme-cartoon', 'Cartoon'), ('retro', 'retro', 'theme-retro', 'Woodgrain retro'),
    ('rain', 'rain', 'theme-rain', 'Digital rain'), ('fairytale', 'fairytale', 'theme-fairytale', 'Fairytale'),
    ('orbital', 'orbital', 'theme-orbital', 'Orbital (clean light sci-fi)'), ('orbitaldark', 'orbitaldark', 'theme-orbitaldark', 'Orbital dark'),
    ('christmas', 'christmas', 'theme-christmas', 'Christmas'), ('cinema', 'cinema', 'theme-cinema', 'Cinema red'),
    ('crayon', 'crayon', 'theme-crayon', 'Crayon box'), ('broken', 'broken', 'theme-broken', 'Broken (deliberately sloppy)'),
]
parts = ['/* Themes adapted from StreamScope (web/theme-*.css) by tools/port_themes.py. Each is active when <html> has\n'
         '   data-ui-theme="<id>". Colours, fonts and backgrounds come from StreamScope; rules for StreamScope\'s panels,\n'
         '   buttons, top bar and fields are mapped to the Show Player\'s. Regenerate rather than edit by hand. */']
stats = []
for tid, f, cls_, label in THEMES:
    src = open(SS + f'theme-{f}.css').read()
    # rules shared by several themes, written :is(html.theme-a, html.theme-b) ...: keep them for this theme
    src = re.sub(r':is\((html\.theme-[\w-]+(?:\s*,\s*html\.theme-[\w-]+)+)\)', lambda m: ('html.' + cls_) if ('html.' + cls_) in [x.strip() for x in m.group(1).split(',')] else 'html.__other__', src)
    rules = tinycss2.parse_stylesheet(src, skip_whitespace=True, skip_comments=True)
    out = []
    port_rule_list(rules, cls_, f':root[data-ui-theme="{tid}"]', out)
    # rename keyframes so themes can't clash with each other or the app
    block = '\n'.join(out)
    for k in set(re.findall(r'@keyframes\s+([\w-]+)', block)):
        block = re.sub(r'\b' + re.escape(k) + r'\b', f'{tid}-{k}', block)
    v = theme_vars(rules, cls_)
    cr = contrast(resolve(v, '--bg'), resolve(v, '--text-primary') or resolve(v, '--text'))
    if cr is not None and cr < 4.5:  # the theme's text is hard to read straight on its background: back the columns
        root = f':root[data-ui-theme="{tid}"]'
        block += f'\n/* text on this theme\'s bare background is hard to read (contrast {cr:.1f}), so the columns get its panel colour */\n{root} .layout > .col {{ background: var(--surface); color: var(--ink); }}'
    if tid in EXTRAS: block += '\n' + EXTRAS[tid]
    parts.append(f'/* ---------- {label} ---------- */\n' + block)
    print(tid, 'contrast', None if cr is None else round(cr, 1))
    stats.append((tid, len(out)))
open(OUT, 'w').write('\n\n'.join(parts) + '\n')
print(stats)
print('classes known:', len(classes))
