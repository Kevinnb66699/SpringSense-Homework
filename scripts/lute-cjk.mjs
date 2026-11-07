// 中文标点旁边的加粗、斜体、删除线（#35）：给 Vditor 自带的 Lute 打补丁，生成 src/renderer/public/lute/lute.min.js。
// CommonMark 的规则（GitHub 也是）：** 里面紧挨着标点、外面紧挨着字时不算加粗，`这是**「重点」**内容`、`**重点：**说明` 显示成星号。
// 中文的标点前后不空格，几乎总是这样。补丁只在旁边是中日韩的字时放宽（和 markdown-it-cjk-friendly 的想法一样）：
// - 开头的 ** 后面是标点时，前面是中日韩的字也能开始加粗；
// - 结尾的 ** 前面是标点时，后面是中日韩的字也能结束加粗。
// 只放宽 * 和 ~（加粗、斜体、删除线，编辑器的 ⌘B / ⌘I / ⌘D 写的就是它们）。_ 不放宽：CommonMark 里 _ 两边都是字（词中间）时本来就不算，
// 中文没有空格，字旁边的 _ 放宽了也还是「词中间」，几乎没有用，反而可能动到 snake_case 之类的写法。
// 英文等别的文字完全照 CommonMark（`English **"quoted"**text` 还是星号）。
// 文件里的字一个都不改，只是应用里显示成加粗；应用自己写出的加粗照 GitHub 的规则写（editorKeys.ts 的 fitEmphasis）。
// 不能在运行时改（CSP 不允许 eval），所以构建时改 lute.min.js 的源码：postinstall 和 electron-vite build（electron.vite.config.ts）都会生成。
// 放在 public/lute/ 而不是 public/vditor/：vditor 目录不进热更新包（随安装包），这份要跟着热更新发布。
// 木兰宽松许可证要求分发时附上许可证：third-party/lute.LICENSE 一起复制到 public/lute/LICENSE（热更新包里也有）。
// 升级 Vditor 后找不到要改的那段代码（或者不止一处）就报错，构建失败，请重新核对 scanDelims 再改这里。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const LUTE_SRC = 'node_modules/vditor/dist/js/lute/lute.min.js'
export const LUTE_OUT = 'src/renderer/public/lute/lute.min.js'
export const LUTE_LICENSE = 'third-party/lute.LICENSE'

// Lute 1.7.6（vditor 3.11.3）scanDelims 里的变量：d 是标记字符（42 *、95 _、126 ~…），
// m 是这串标记前面的字、n 是后面的字（码位；行首、行尾是 10）。下面两句确认 m、n 哪个是哪个
const BEFORE = 'ac=F.IsUnicodeWhitespace(m);ad=K.IsPunct(m)||K.IsSymbol(m);'
const AFTER = 'aa=F.IsUnicodeWhitespace(n);ab=K.IsPunct(n)||K.IsSymbol(n);'
// 左侧 flanking（能开始）、右侧 flanking（能结束）：ag = 后面不是空白，且（后面不是标点，或前面是空白、标点）；ah 反过来
const FLANKING = 'ag=!aa&&(!ab||ac||ad);ah=!ac&&(!ad||aa||ab);'

/** 中日韩的字（码位范围，含两端） */
export const CJK_RANGES = [
  [0x1100, 0x11ff], // 谚文字母
  [0x2e80, 0x2fdf], // 中日韩部首补充、康熙部首
  [0x3000, 0x9fff], // 中日韩符号和标点、平假名、片假名、注音、谚文兼容字母、中日韩笔画、扩展 A、中日韩统一表意文字
  [0xa960, 0xa97f], // 谚文字母扩展 A
  [0xac00, 0xd7ff], // 谚文音节、谚文字母扩展 B
  [0xf900, 0xfaff], // 中日韩兼容表意文字
  [0xff00, 0xffef], // 全角、半角形式
  [0x20000, 0x3ffff] // 表意文字补充平面（扩展 B–H、兼容表意文字补充）
]

/** 码位变量 r 是中日韩的字、标记是 * 或 ~ 时为真的 JS 表达式 */
const cjk = (r) => `((42===d||126===d)&&(${CJK_RANGES.map(([lo, hi]) => `${r}>=${lo}&&${r}<=${hi}`).join('||')}))`

const once = (source, snippet) => {
  const at = source.indexOf(snippet)
  if (at < 0 || source.indexOf(snippet, at + 1) >= 0) throw new Error(`[lute-cjk] lute.min.js 里的 scanDelims 和预期的不一样（${snippet} 出现了 ${source.split(snippet).length - 1} 次），升级 Vditor 后请重新核对 scripts/lute-cjk.mjs`)
  return at
}

/** 打补丁：返回改好的 lute.min.js。找不到要改的代码（或不止一处）时抛错 */
export function patchLute(source) {
  const head = once(source, '.prototype.scanDelims=function')
  const at = once(source, FLANKING)
  if (!(head < once(source, BEFORE) && head < once(source, AFTER) && Math.max(source.indexOf(BEFORE), source.indexOf(AFTER)) < at))
    throw new Error('[lute-cjk] lute.min.js 里的 scanDelims 和预期的不一样，升级 Vditor 后请重新核对 scripts/lute-cjk.mjs')
  const patched = `ag=!aa&&(!ab||ac||ad||${cjk('m')});ah=!ac&&(!ad||aa||ab||${cjk('n')});`
  return `// Lute（https://github.com/88250/lute，木兰宽松许可证第 2 版，见同目录的 LICENSE），改过：中日韩的字旁边的标点不打断加粗等（SpringSense Homework scripts/lute-cjk.mjs）\n${source.slice(0, at)}${patched}${source.slice(at + FLANKING.length)}`
}

/** 读 node_modules 里的 lute.min.js，写出打好补丁的和它的许可证 LICENSE（内容没变时不重写）。返回 lute.min.js 写到的路径 */
export function writePatchedLute(root) {
  const out = join(root, LUTE_OUT)
  const patched = patchLute(readFileSync(join(root, LUTE_SRC), 'utf8'))
  const license = readFileSync(join(root, LUTE_LICENSE), 'utf8')
  mkdirSync(dirname(out), { recursive: true })
  for (const [path, text] of [[out, patched], [join(dirname(out), 'LICENSE'), license]])
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) writeFileSync(path, text)
  return out
}

// node scripts/lute-cjk.mjs（postinstall）
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  if (!existsSync(join(root, LUTE_SRC))) {
    console.warn(`[lute-cjk] ${LUTE_SRC} 不存在，跳过`)
    process.exit(0)
  }
  console.log('[lute-cjk] wrote', writePatchedLute(root))
}
