const assert = require('node:assert/strict')

// Verify the rendered branches themselves, including unoccupied rows.
module.exports = async function assertTreeShelf(page, { fit = false } = {}) {
  const issues = await page.locator('.tree-shelf').evaluate((shelf, fit) => {
    const errors = []
    const wood = shelf.querySelector('.shelf-wood')
    const bounds = shelf.getBoundingClientRect()
    const books = [...shelf.querySelectorAll('.tree-open')]
    const branches = [...wood.querySelectorAll('.shelf-branch')]
    const bottom = document.querySelector('.app-frame > .safe-bottom')?.getBoundingClientRect().top ?? innerHeight
    if (fit && (bounds.y < 0 || bounds.bottom > bottom + 1)) errors.push(['cut off',bounds.y,bounds.bottom,bottom])
    if (getComputedStyle(wood).pointerEvents !== 'none') errors.push('wood intercepts taps')
    const rows=shelf.closest('.home-books') ? Math.ceil(books.length/3) : 4
    if (branches.length !== rows || books.length > 12) errors.push(['rows',branches.length,books.length])
    const rowHeight = bounds.height / rows
    for(let j = 1; j < branches.length; j++){
      const gap = branches[j].getScreenCTM().f - branches[j-1].getScreenCTM().f
      if(Math.abs(gap-rowHeight)>1) errors.push(['row gap',j,gap,rowHeight])
    }
    for (const branch of branches) {
      const rect = branch.getBoundingClientRect()
      if (rect.width < bounds.width * .92 || rect.left < bounds.left || rect.right > bounds.right ||
          rect.top < bounds.top || rect.bottom > bounds.bottom) errors.push(['short or clipped',rect.toJSON()])
    }
    books.forEach((book,i) => {
      const b = book.querySelector('.tree-cover').getBoundingClientRect()
      if (books.length === 1 && Math.abs(b.left + b.width/2 - bounds.left - bounds.width/2) > 1)
        errors.push(['off center',b.left,b.width,bounds.width])
      const title = book.querySelector('.tree-name').getBoundingClientRect()
      if (b.width < 32 || b.height < 44 || title.bottom > book.getBoundingClientRect().bottom + 1)
        errors.push(['cover or title',i,b.width,b.height,title.bottom,book.getBoundingClientRect().bottom])
      const y = branches[Math.floor(i/3)]?.getScreenCTM()?.f
      // A pointer hover lifts the cover by up to 4 CSS pixels.
      if (!Number.isFinite(y) || b.bottom - y > 1 || y - b.bottom > 5) errors.push(['misaligned',i,b.bottom,y])
    })
    return errors
  }, fit)
  assert.deepEqual(issues, [])
}
