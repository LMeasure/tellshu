/**
 * 弹层手势隔离。
 * 学习页切词、阅读器翻页都在祖先节点上听 pointer / touch。
 * 弹窗若画在这些容器里面，按下再拖动会冒泡到下层，把「选文字」做成「整页平移」，
 * 并且切词跟手时改过的透明度若不清掉，页面会一直发灰。
 * 弹层根节点带上 data-gesture-shield，下层手势在按下时直接放过。
 */

export const GESTURE_SHIELD_ATTR = 'data-gesture-shield'

const SHIELD_SELECTOR = [
  `[${GESTURE_SHIELD_ATTR}]`,
  '[role="dialog"]',
  '[aria-modal="true"]',
  '[data-testid="search-overlay"]',
  '[data-testid="word-popover"]',
  '[data-testid="selection-popup"]',
  '[data-testid="pdf-translate-popup"]',
  '[data-testid="pdf-selection-toolbar"]',
].join(',')

/** 这次按下是不是落在已打开的弹层 / 对话框 / 搜索层上 */
export function isGestureShieldTarget(target: EventTarget | null): boolean {
  const el =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  if (!el) return false
  return el.closest(SHIELD_SELECTOR) !== null
}

/**
 * pointerup 关掉遮罩之后，浏览器仍可能补发 click，打到刚露出来的页面上。
 * 在捕获阶段吞掉紧接着的这一下。
 */
export function swallowFollowingClick(): void {
  // 只拦截本次手势补发的 click。新的按下或键盘激活不属于这次关闭。
  const clear = () => {
    window.clearTimeout(timer)
    window.removeEventListener('click', swallow, true)
    window.removeEventListener('pointerdown', clear, true)
    window.removeEventListener('keydown', clear, true)
  }
  const swallow = (ev: MouseEvent) => {
    clear()
    if (ev.detail === 0) return
    ev.stopPropagation()
    ev.preventDefault()
  }
  const timer = window.setTimeout(clear, 400)
  window.addEventListener('click', swallow, true)
  window.addEventListener('pointerdown', clear, true)
  window.addEventListener('keydown', clear, true)
}
