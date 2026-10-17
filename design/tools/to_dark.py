"""把浅色画板按「纸与墨 · 深色」调色板转成深色版。按用途（背景 / 文字图标 / 描边）分别映射。

改了浅色画板后重新生成深色版（在 design/project 下运行）：
  python3 ../tools/to_dark.py . '[["Dashboard.dc.html","DashboardDark.dc.html"],["Workspace.dc.html","WorkspaceDark.dc.html"],["Conflict.dc.html","ConflictDark.dc.html"],["Settings.dc.html","SettingsDark.dc.html"],["Courses.dc.html","CoursesDark.dc.html"]]'
输出最后会列出没有对应深色值的颜色（unmapped），在 MAP 里补上即可。颜色值与 handoff/theme/tokens.css 的深色部分一致。
"""
import re, sys, collections

def M(bg, fg=None, border=None):
    return {'bg': bg, 'fg': fg or bg, 'border': border or bg}

MAP = {
    # 面与线
    '#FFFFFF': M('#24231F', '#FFFFFF', '#34322D'),
    '#F7F5F0': M('#1B1A17'),
    '#EFEBE3': M('#161512', '#2E2C28', '#2E2C28'),
    '#E3DDD1': M('#2A2824', '#45423B', '#34322D'),
    '#E6E1D7': M('#34322D'),
    '#D8D0C2': M('#45423B'),
    '#DCD4C6': M('#45423B'),
    '#B9AF9E': M('#5A564E', '#7B776F', '#5A564E'),
    '#CFC6B6': M('#45423B', '#6C6862', '#45423B'),
    '#D6CEBF': M('#45423B'),
    '#DDD5C7': M('#45423B'),
    '#E1DBCF': M('#3A3833'),
    '#E0D9CC': M('#3A3833'),
    '#F4F1EA': M('#2A2925'),
    '#F1EEE7': M('#2C2B27'),
    '#ECE8E0': M('#2E2D29'),
    '#ECE7DE': M('#161512'),
    '#EEEAE2': M('#2A2926'),
    '#F8F6F1': M('#33312C'),
    '#FBFAF7': M('#211F1C'),
    '#FAF8F4': M('#201F1C'),
    '#F3F0EA': M('#2A2925'),
    '#F1EEE8': M('#262522'),
    '#D9CDB9': M('#5C5040'),
    '#4E3F2A': M('#F1E7D6'),
    '#D3C9B8': M('#45423B'),
    '#A39D92': M('#45423B', '#7B776F', '#45423B'),
    '#8A8478': M('#6C6862'),
    '#B3AA9A': M('#6C6862'),
    '#5C5850': M('#B2ADA4'),
    '#B5BAC3': M('#B5BAC3'),
    '#8F7A55': M('#BCA67E'),
    # 文字
    '#1D2129': M('#3A3833', '#ECE8E1', '#ECE8E1'),
    '#4B515B': M('#C2BDB3'),
    '#6B7079': M('#9A958B'),
    '#8A8F98': M('#7B776F'),
    '#5C626C': M('#B2ADA4'),
    # 主色
    '#3355C8': M('#4A6AD8', '#93A9F5', '#5C7BE3'),
    '#26429F': M('#3B58BE', '#B3C3FA', '#3B58BE'),
    '#2E4FB8': M('#3B58BE', '#B3C3FA', '#3B58BE'),
    '#DEE4F6': M('#26304F', '#26304F', '#3D4F8F'),
    '#E2E7F7': M('#2A3455'),
    '#EEF2FC': M('#222A42'),
    '#F5F7FD': M('#20263A'),
    '#F4F6FC': M('#20263A'),
    '#EEF1FB': M('#222A42'),
    '#B9C6EE': M('#3D4F8F'),
    '#C9D4F4': M('#3D4F8F'),
    '#D5DDF4': M('#34416B'),
    '#4B6BCF': M('#8DA4F2'),
    # 成功
    '#276B43': M('#2E5C40', '#74C795', '#2C4A38'),
    '#2F8A55': M('#52B07A'),
    '#E3F0E7': M('#1E3327'),
    '#C9E2D1': M('#2C4A38'),
    '#C5DFCC': M('#2C4A38'),
    '#D5E8DB': M('#2C4A38'),
    '#1F5134': M('#A6DDBB'),
    '#EEF6F0': M('#1C3226'),
    '#F3F9F5': M('#1A2D22'),
    '#3D8B5A': M('#6BBF8A'),
    # 警告
    '#A84B0B': M('#8A4510', '#EFA867', '#8A4510'),
    '#D9690F': M('#E68A3E'),
    '#C2570C': M('#C26A28', '#EFA867', '#C26A28'),
    '#FBEEDF': M('#3A2A1B'),
    '#FBF0E4': M('#352819'),
    '#F0D2B2': M('#57402A'),
    '#F0C9A0': M('#6A4A2C'),
    '#EBC8A4': M('#6A4A2C'),
    '#D9A877': M('#6A4A2C'),
    '#6E3507': M('#F3C9A0'),
    '#8F3F08': M('#F3C9A0'),
    '#8A5A2B': M('#D6AC88'),
    '#B0742B': M('#D9A35E'),
    # 危险
    '#B42D27': M('#C2443B', '#F08F87', '#C2443B'),
    '#D23B32': M('#E8675E'),
    '#C0322B': M('#C2443B', '#F08F87', '#C2443B'),
    '#FAE6E3': M('#3B2321'),
    '#FAE3DF': M('#3D2321'),
    '#FDF3F1': M('#2E1F1D'),
    '#EFC3BD': M('#5A322E'),
    '#EFC0B8': M('#5E302B'),
    '#EFC9C2': M('#5A2F2A'),
    '#E9BDB7': M('#6A3A35'),
    '#E7BDB8': M('#6A3A35'),
    '#9A2620': M('#F08F87'),
    '#7E1F1A': M('#F6B8B2'),
    '#7A1F1A': M('#F6B8B2'),
    '#8A2A24': M('#F0A39C'),
    # 课程
    '#137C8B': M('#137C8B', '#6FC8D4', '#1C95A6'),
    '#0F6874': M('#6FC8D4'),
    '#E3F1F3': M('#19333A'),
    '#E6F3F4': M('#172F33'),
    '#F1F8F9': M('#152A2E'),
    '#B8DDE2': M('#24525A'),
    '#A9D2D8': M('#24525A'),
    '#6C4AB6': M('#6C4AB6', '#B7A3F2', '#8A70D0'),
    '#EEE9F8': M('#2D2640'),
    '#6B7A1E': M('#6B7A1E', '#BCC968', '#8C9E2A'),
    '#EFF2DF': M('#2A2F1B'),
    '#56631A': M('#BCC968'),
    '#B23A6B': M('#B23A6B', '#EF93BA', '#CC5A88'),
    '#F8E8EE': M('#3A2330'),
    '#80583A': M('#80583A', '#D6AC88', '#9E7350'),
    '#F3ECE4': M('#33281F'),
}

unmapped = collections.Counter()

def map_hex(h, role):
    k = h.upper()
    if k in MAP:
        return MAP[k][role]
    unmapped[k] += 1
    return h

HEX = re.compile(r'#[0-9A-Fa-f]{6}\b')

def rgba_fix(v):
    def f(m):
        r, g, b, a = [x.strip() for x in m.group(1).split(',')]
        a = float(a)
        key = (r, g, b)
        if key == ('60', '44', '20'):
            return 'rgba(0, 0, 0, %.2f)' % min(0.6, a * 3)
        if key == ('20', '16', '10'):
            return 'rgba(0, 0, 0, %.2f)' % min(0.65, a * 2.2)
        if key == ('29', '33', '41'):
            return 'rgba(0, 0, 0, 0.55)'
        if key in (('35', '52', '120'), ('20', '30', '60')):
            return 'rgba(0, 0, 0, %.2f)' % min(0.5, a * 1.6)
        if key == ('255', '255', '255'):
            return 'rgba(255, 255, 255, %.2f)' % min(0.08, a * 0.08)
        return m.group(0)
    return re.sub(r'rgba\(([^)]*)\)', f, v)

def css_role(prop):
    p = prop.strip().lower()
    if p.startswith('background'):
        return 'bg'
    if p.startswith('border') or p.startswith('outline') and p != 'outline-color' or p.startswith('column-rule'):
        return 'border'
    if p == 'box-shadow':
        return 'bg'
    return 'fg'

def map_decls(text):
    out = []
    for part in re.split(r'(;)', text):
        m = re.match(r'(\s*)([a-zA-Z-]+)(\s*:\s*)(.*)', part, re.S)
        if not m:
            out.append(part)
            continue
        role = css_role(m.group(2))
        val = HEX.sub(lambda h: map_hex(h.group(0), role), m.group(4))
        out.append(m.group(1) + m.group(2) + m.group(3) + rgba_fix(val))
    return ''.join(out)

def map_css_block(css):
    # 只改 { } 里的声明
    return re.sub(r'\{([^{}]*)\}', lambda m: '{' + map_decls(m.group(1)) + '}', css)

def js_role(name):
    n = name.lower()
    if any(k in n for k in ('bg', 'background', 'tint', 'solid', 'fill', 'track')):
        return 'bg'
    if any(k in n for k in ('border', 'line', 'ring', 'outline')):
        return 'border'
    return 'fg'

def map_js(js):
    lines = []
    for line in js.split('\n'):
        names = [(m.end(), m.group(1)) for m in re.finditer(r'([A-Za-z_][\w]*)\s*(?::(?!:)|=(?!=|>))', line)]
        def f(m):
            pos = m.start()
            name = ''
            for end, nm in names:
                if end <= pos:
                    name = nm
            return map_hex(m.group(0), js_role(name))
        line = re.sub(r"(?<=['\"])#[0-9A-Fa-f]{6}(?=['\"])", f, line)
        lines.append(rgba_fix(line))
    return '\n'.join(lines)

def convert(src, links):
    i = src.index('<x-dc>')
    j = src.index('</x-dc>') + len('</x-dc>')
    head, tpl, rest = src[:i], src[i:j], src[j:]
    # helmet 里的 <style>
    tpl = re.sub(r'(<style>)(.*?)(</style>)', lambda m: m.group(1) + ':root{color-scheme:dark}\n' + map_css_block(m.group(2)) + m.group(3), tpl, count=1, flags=re.S)
    # style="..."
    tpl = re.sub(r'style="([^"]*)"', lambda m: 'style="' + map_decls(m.group(1)) + '"', tpl)
    # SVG 属性
    tpl = re.sub(r'(stroke|fill)="(#[0-9A-Fa-f]{6})"', lambda m: '%s="%s"' % (m.group(1), map_hex(m.group(2), 'bg' if m.group(1) == 'fill' and m.group(2).upper() in ('#FFFFFF', '#F7F5F0', '#EFEBE3', '#F4F1EA', '#E6E1D7', '#EEEAE2') else 'fg')), tpl)
    for a, b in links.items():
        tpl = tpl.replace('href="%s"' % a, 'href="%s"' % b)
    rest = map_js(rest)
    for a, b in links.items():
        rest = rest.replace("'%s'" % a, "'%s'" % b)
    head = re.sub(r'<title>([^<]*)</title>', lambda m: '<title>' + m.group(1) + ' · 深色</title>', head, count=1)
    return head + tpl + rest

if __name__ == '__main__':
    import json
    src_dir, pairs = sys.argv[1], json.loads(sys.argv[2])
    links = {a: b for a, b in pairs}
    for a, b in pairs:
        s = open(f'{src_dir}/{a}', encoding='utf-8').read()
        open(f'{src_dir}/{b}', 'w', encoding='utf-8').write(convert(s, links))
        print('wrote', b)
    print('unmapped:', dict(unmapped))
