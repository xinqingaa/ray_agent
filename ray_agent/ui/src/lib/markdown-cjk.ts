type MdastNode = {
  type: string
  value?: string
  url?: string
  children?: MdastNode[]
}

const SKIP_CONTAINER_TYPES = new Set(['code', 'inlineCode', 'html', 'yaml', 'toml'])
const CJK_CHAR_RE = /[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]/
const WHITESPACE_RE = /\s/

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && WHITESPACE_RE.test(ch)
}

function charAtEdge(node: MdastNode | undefined, edge: 'start' | 'end'): string | undefined {
  if (!node) return undefined
  if (node.type === 'text' && node.value) {
    return edge === 'start' ? node.value[0] : node.value[node.value.length - 1]
  }
  if (node.type === 'inlineCode' || node.type === 'link' || node.type === 'strong' || node.type === 'emphasis' || node.type === 'delete') {
    // 非空白行内元素视作词内有效边界字符
    return 'x'
  }
  if (node.type === 'break' || node.type === 'softBreak') return '\n'
  if (Array.isArray(node.children) && node.children.length > 0) {
    return charAtEdge(edge === 'start' ? node.children[0] : node.children[node.children.length - 1], edge)
  }
  return undefined
}

type Boundary = {
  index: number
  offset: number
  before: string | undefined
  after: string | undefined
}

function canOpen(marker: string, before: string | undefined, after: string | undefined, requireCjk: boolean): boolean {
  if (!after || isWhitespace(after)) return false
  if (marker === '*' && (before === '*' || after === '*')) return false
  if (requireCjk && !(CJK_CHAR_RE.test(before ?? '') || CJK_CHAR_RE.test(after))) return false
  return true
}

function canClose(marker: string, before: string | undefined, after: string | undefined, requireCjk: boolean): boolean {
  if (!before || isWhitespace(before)) return false
  if (marker === '*' && (before === '*' || after === '*')) return false
  if (requireCjk && !(CJK_CHAR_RE.test(before) || CJK_CHAR_RE.test(after ?? ''))) return false
  return true
}

function findNextPair(children: MdastNode[], marker: '**' | '~~' | '*'): [Boundary, Boundary] | null {
  const len = marker.length
  const requireCjk = marker === '*'
  let opener: Boundary | null = null

  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (child.type !== 'text' || !child.value) continue
    const text = child.value
    let pos = 0
    while (pos <= text.length - len) {
      const hit = text.indexOf(marker, pos)
      if (hit < 0) break

      // 跳过连续更长定界符（例如 ** 模式遇到 *** 时，优先吃外层 ** 并把剩余 * 留给内部 emphasis，但避免把 **** 当成成对闭合）
      const before = hit > 0 ? text[hit - 1] : charAtEdge(children[i - 1], 'end')
      const after = hit + len < text.length ? text[hit + len] : charAtEdge(children[i + 1], 'start')

      if (opener) {
        let closeHit = hit
        if (marker === '**' && text[closeHit + len] === '*') {
          // 遇到 *** 结尾时向右移一位消耗外层 **，把剩余 * 留在内部交由 emphasis 嵌套解析
          while (closeHit + len < text.length && text[closeHit + len] === '*') {
            closeHit += 1
          }
        }
        const closeBefore = closeHit > 0 ? text[closeHit - 1] : charAtEdge(children[i - 1], 'end')
        const closeAfter = closeHit + len < text.length ? text[closeHit + len] : charAtEdge(children[i + 1], 'start')
        const nonEmpty = i > opener.index || closeHit > opener.offset + len
        if (nonEmpty && canClose(marker, closeBefore, closeAfter, requireCjk)) {
          return [opener, {index: i, offset: closeHit, before: closeBefore, after: closeAfter}]
        }
      }
      if (!opener && canOpen(marker, before, after, requireCjk)) {
        opener = {index: i, offset: hit, before, after}
      }
      pos = hit + len
    }
  }
  return null
}

function applyMarkerPass(children: MdastNode[], marker: '**' | '~~' | '*', nodeType: 'strong' | 'delete' | 'emphasis'): MdastNode[] {
  let current = children
  while (true) {
    const pair = findNextPair(current, marker)
    if (!pair) break
    const [open, close] = pair
    const len = marker.length
    const next: MdastNode[] = []

    for (let i = 0; i < open.index; i++) next.push(current[i])

    const openText = current[open.index].value ?? ''
    const beforeOpen = openText.slice(0, open.offset)
    if (beforeOpen) next.push({type: 'text', value: beforeOpen})

    const inner: MdastNode[] = []
    if (open.index === close.index) {
      const middle = openText.slice(open.offset + len, close.offset)
      if (middle) inner.push({type: 'text', value: middle})
    } else {
      const afterOpen = openText.slice(open.offset + len)
      if (afterOpen) inner.push({type: 'text', value: afterOpen})
      for (let i = open.index + 1; i < close.index; i++) inner.push(current[i])
      const closeText = current[close.index].value ?? ''
      const beforeClose = closeText.slice(0, close.offset)
      if (beforeClose) inner.push({type: 'text', value: beforeClose})
    }

    const wrappedChildren = transformChildren(inner)
    next.push({type: nodeType, children: wrappedChildren})

    const closeText = current[close.index].value ?? ''
    const afterClose = closeText.slice(close.offset + len)
    if (afterClose) next.push({type: 'text', value: afterClose})

    for (let i = close.index + 1; i < current.length; i++) next.push(current[i])
    current = next
  }
  return current
}

function transformChildren(children: MdastNode[]): MdastNode[] {
  const walked = children.map(child => transformNode(child))
  let next = applyMarkerPass(walked, '**', 'strong')
  next = applyMarkerPass(next, '~~', 'delete')
  next = applyMarkerPass(next, '*', 'emphasis')
  return next
}

function transformNode(node: MdastNode): MdastNode {
  if (SKIP_CONTAINER_TYPES.has(node.type) || !Array.isArray(node.children)) return node
  node.children = transformChildren(node.children)
  return node
}

/**
 * 修正 CommonMark 对中文标点紧贴 `**加粗**`、`~~删除线~~`、`*斜体*` 的界定符限制，
 * 在保持代码块、行内代码与链接地址不受影响的前提下，于 mdast 文本节点层安全补全行内格式。
 */
export function remarkCjkStrong() {
  return (tree: MdastNode) => {
    transformNode(tree)
  }
}
