import { strict as assert } from 'node:assert'
import { JSDOM } from 'jsdom'
import { swallowFollowingClick } from '../src/lib/gestureShield'

const { window } = new JSDOM('<button>Open</button>')
Object.assign(globalThis, { window })
const button = window.document.querySelector('button')!
let clicks = 0
button.addEventListener('click', () => clicks++)
const click = () => button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }))
swallowFollowingClick()
click()
assert.equal(clicks, 0)
for (let i = 1; i <= 25; i++) {
  swallowFollowingClick()
  button.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
  click()
  assert.equal(clicks, i)
}
swallowFollowingClick()
button.click()
assert.equal(clicks, 26)
window.close()
console.log('PASS suppressed ghost click, accepted 25 fresh presses and keyboard activation')
