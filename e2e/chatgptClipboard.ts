// ChatGPT 网页上选中回答、⌘C 复制时剪贴板里的样子（照真的剪贴板的结构写的，内容是编的）：
// HTML 里每个公式是 <span data-math-source="原文" data-math-display="true|false">\(…\)</span>，外面套着几层 div、span；
// 纯文字是 Markdown，又转义了一遍：分隔符写成 \\( \\)、\\[ \\]，公式块的换行没了（\\ 换行写成 \\\）。
// 用在 markdown-paste.spec.ts（即时渲染）、markdown-source.spec.ts（源码模式）

const CASES = String.raw`\boxed{
\begin{cases}
\sum F_x=ma_x\\
\sum F_y=ma_y
\end{cases}
}`

const math = (tex: string, display: boolean): string =>
  `<span data-math-source="${tex}" data-math-display="${display}">${display ? `\\[\n${tex}\n\\]` : `\\(${tex}\\)`}</span>`

export const CHATGPT_HTML =
  "<meta charset='utf-8'><div><div></div><div><div>" +
  '<p><span>牛顿第二定律的</span><span><span><strong>矢量形式</strong></span></span><span>：</span></p>' +
  '<h2><span><strong>1. 矢量公式</strong></span></h2>' +
  `<div>${math(String.raw`\boxed{\sum \vec F=m\vec a}`, true)}</div>` +
  '<p><span>其中：</span></p>' +
  `<ul><li><div><div><p><span>${math(String.raw`\sum\vec F`, false)}</span><span>：合外力，单位 N。</span></p></div></div></li>` +
  `<li><div><div><p><span>${math(String.raw`\mathrm{m/s^2}`, false)}</span><span>：加速度的单位。</span></p></div></div></li></ul>` +
  `<p><span>由于质量 </span><span>${math('m', false)}</span><span> 是正数，所以</span><span><span><strong>加速度 ${math(String.raw`\vec a`, false)} 与合外力同向。</strong></span></span></p>` +
  '<table><thead><tr><th>符号</th><th>含义</th></tr></thead><tbody>' +
  `<tr><td>${math(String.raw`K=\frac12m|\vec v|^2`, false)}</td><td>动能</td></tr>` +
  `<tr><td>${math(String.raw`\|\vec F\|`, true)}</td><td>力的大小</td></tr></tbody></table>` +
  `<div>${math(CASES, true)}</div>` +
  String.raw`<pre><code>\(这不是公式\)</code></pre>` +
  '</div></div></div>'

export const CHATGPT_PLAIN = String.raw`牛顿第二定律的**矢量形式**：

## **1. 矢量公式**

\\[ \boxed{\sum \vec F=m\vec a} \\]

其中：

- \\(\sum\vec F\\)：合外力，单位 N。
- \\(\mathrm{m/s^2}\\)：加速度的单位。

由于质量 \\(m\\) 是正数，所以**加速度 \\(\vec a\\) 与合外力同向。**

| 符号 | 含义 |
| --- | --- |
| \\(K=\frac12m\|\vec v\|^2\\) | 动能 |
| \\[ \\|\vec F\\| \\] | 力的大小 |

\\[ \boxed{ \begin{cases} \sum F_x=ma_x\\\ \sum F_y=ma_y \end{cases} } \\]

~~~
\(这不是公式\)
~~~
`

/** 源码模式里粘贴 CHATGPT_PLAIN（带着 CHATGPT_HTML）得到的原文：公式换成 HTML 里的原文，表格里的写成行内的、| 写成 \vert，代码块里的不动 */
export const CHATGPT_MARKDOWN = String.raw`牛顿第二定律的**矢量形式**：

## **1. 矢量公式**

$$
\boxed{\sum \vec F=m\vec a}
$$

其中：

- $\sum\vec F$：合外力，单位 N。
- $\mathrm{m/s^2}$：加速度的单位。

由于质量 $m$ 是正数，所以**加速度 $\vec a$ 与合外力同向。**

| 符号 | 含义 |
| --- | --- |
| $K=\frac12m\vert\vec v\vert^2$ | 动能 |
| $\Vert\vec F\Vert$ | 力的大小 |

$$
${CASES}
$$

~~~
\(这不是公式\)
~~~
`
