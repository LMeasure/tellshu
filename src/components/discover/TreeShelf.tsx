import { memo, useId, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

const row = 180
const maxRows = 4
export const shelfPageSize = maxRows * 3

type PagerProps = { page: number; pages: number; onChange: (page: number) => void }

export function ShelfPager({ page, pages, onChange }: PagerProps) {
  if (pages <= 1) return null
  return (
    <div className="shelf-pages" role="group" aria-label="书架翻页">
      <button type="button" disabled={page === 0} onClick={() => onChange(page - 1)}>
        <ChevronLeft size={18} aria-hidden /><span className="sr-only">上一页</span>
      </button>
      <span aria-live="polite">{pages>15 ? <input key={page} aria-label="跳到指定页" inputMode="numeric"
        defaultValue={page+1} onFocus={e=>e.currentTarget.select()}
        onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
        onBlur={e=>{
          const n=Number(e.currentTarget.value)
          if(Number.isInteger(n)&&n>0&&n<=pages)onChange(n-1)
          else e.currentTarget.value=String(page+1)
        }}/> : page+1} / {pages}</span>
      <button type="button" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>
        <span className="sr-only">下一页</span><ChevronRight size={18} aria-hidden />
      </button>
    </div>
  )
}

/** 树干和整层横枝共用画布，书只占据上面的网格。空位不生成按钮。 */
export function TreeShelf({ children, count }: { children: ReactNode; count?: number }) {
  const rows = count === undefined ? maxRows : Math.min(maxRows, Math.ceil(count / 3))
  if (!rows) return null
  return (
    <div className="tree-shelf" data-rows={rows}>
      <ShelfWood rows={rows} />
      <div className="tree-books" style={{ gridTemplateRows: `repeat(${rows}, var(--row))` }}>
        {children}
      </div>
    </div>
  )
}

/** 各层从同一根树干长出，枝端留出叶片的宽度。 */
const ShelfWood = memo(function ShelfWood({ rows }: { rows: number }) {
  const id = useId().replace(/:/g, '')
  const height = rows * row
  const leaf = (x: number, y: number, angle: number, size: number, color = '#62824d') => (
    <use href={`#${id}-leaf`} transform={`translate(${x} ${y}) rotate(${angle}) scale(${size})`} fill={color} />
  )
  const tips = [
    <>
      <path d="M361 2 Q379 -3 378 -34 M375 -14 Q379 -22 389 -25 M378 -24 L370 -34" />
      {leaf(378,-33,17,1.02,'#8ba052')}
      {leaf(373,-30,-48,.93)}
      {leaf(383,-22,35,.91,'#466e48')}
      {leaf(374,-11,-39,1.04,'#4b754c')}
      {leaf(373,-8,65,1.1,'#8ea555')}
      {leaf(368,-3,-76,.63,'#a5b95c')}
    </>,
    <>
      <path d="M362 2 Q372 0 382 -18 L387 -31 M377 -10 Q369 -14 368 -25" />
      {leaf(387,-30,18,.92,'#62824d')}
      {leaf(382,-18,-23,1.04,'#95a947')}
      {leaf(380,-15,59,.78,'#4b754c')}
      {leaf(369,-22,-26,.82)}
      {leaf(372,-13,-58,.85,'#91a758')}
      {leaf(371,-4,78,1.08,'#567943')}
    </>,
    <>
      <path d="M360 2 Q380 0 375 -28 M375 -12 Q380 -18 387 -20" />
      {leaf(375,-26,-18,1.13,'#557d4d')}
      {leaf(376,-20,28,1.12,'#8da954')}
      {leaf(384,-19,34,.81)}
      {leaf(374,-9,-50,1,'#91a758')}
      {leaf(372,-5,60,1.07,'#4d7448')}
      {leaf(366,-2,-64,.62,'#5a8249')}
    </>,
    <>
      <path d="M363 1 Q377 -3 381 -29 M376 -10 Q386 -14 389 -22 M378 -17 Q371 -20 368 -26" />
      {leaf(381,-27,15,1.02,'#66854a')}
      {leaf(371,-22,-38,.93,'#9fae56')}
      {leaf(386,-18,30,.85,'#527448')}
      {leaf(374,-8,-28,1.02,'#5b7e45')}
      {leaf(375,-7,72,.94,'#90a952')}
      {leaf(367,-3,-68,.67,'#76914b')}
    </>,
  ]
  return (
    <svg className="shelf-wood" viewBox={`0 0 400 ${height}`} preserveAspectRatio="none"
      aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-bark`}>
          <stop stopColor="#573929" />
          <stop offset=".4" stopColor="#875237" />
          <stop offset=".8" stopColor="#ba8050" />
          <stop offset="1" stopColor="#9d663e" />
        </linearGradient>
        <linearGradient id={`${id}-limb`} x2="0" y1="-9" y2="9" gradientUnits="userSpaceOnUse">
          <stop stopColor="#dfab6d" />
          <stop offset=".52" stopColor="#bf844e" />
          <stop offset=".86" stopColor="#995f36" />
          <stop offset="1" stopColor="#76462c" />
        </linearGradient>
        <g id={`${id}-leaf`} stroke="none">
          <path d="M0 0 C-8 -6 -5 -14 1 -20 C6 -13 7 -5 0 0Z" />
          <path fill="#f5ef9b" opacity=".23" d="M0 0 Q-2 -9 1 -20 C6 -13 7 -5 0 0" />
          <path d="M0 0 Q-1 -5 0 -14" fill="none" stroke="#e9eaa5" strokeWidth=".7" opacity=".65" />
        </g>
        <g id={`${id}-limb-shape`}>
          <path fill="#69462b" opacity=".1" d="M19 6 H364 Q377 6 382 -1 Q376 12 350 13 L84 15 Q32 15 20 37Z" />
          <path fill={`url(#${id}-limb)`}
            d="M17 -21 Q20 0 48 0 H354 Q371 0 380 -11 Q376 7 350 8
              C250 10 195 10 114 11 C68 12 30 9 18 34Z" />
          <path fill="#774529" d="M19 20 Q38 8 102 9 Q59 11 39 16 Q27 18 19 30Z" />
          <path fill="none" strokeLinecap="round" d="M29 2 Q44 .8 94 1.4 H348 Q363 1.5 370 -2"
            stroke="#ffda94" strokeWidth="1.4" />
          <path fill="none" strokeLinecap="round" d="M34 10 Q66 4 128 6 T249 5 M280 4 Q322 6 361 3"
            stroke="#875331" strokeWidth=".95" />
          <path fill="none" stroke="#e8b575" strokeWidth=".85" d="M23 19 Q40 9 82 9 M97 3 Q146 5 173 3" />
        </g>
      </defs>

      {/* 一条连续的树皮轮廓，树冠与根部只收尾一次。 */}
      <g transform="translate(5 0)">
        <path fill={`url(#${id}-bark)`} d={`M1 25 Q11 18 20 23
          C13 60 25 83 19 120 ${'c-7 64 10 110 0 180 '.repeat(rows - 1)}
          q-4 41 10 49 l14 6 q-17 1 -26 -4 q-5 4 -14 2 q4 -15 1 -44
          ${'c-5 -59 4 -123 0 -180 '.repeat(rows - 1)} Q0 64 1 25Z`} />
        <g fill="none" strokeLinecap="round">
          <path stroke="#4c3024" opacity=".72" strokeWidth="1.8"
            d={`M6 27 Q2 52 9 79 T8 125 ${'c-8 55 8 119 0 180 '.repeat(rows - 1)} q-3 35 -2 43`} />
          <path stroke="#ecc185" opacity=".7" strokeWidth="1.1"
            d={`M15 28 Q12 54 17 82 T15 126 ${'c-5 47 7 118 0 180 '.repeat(rows - 1)} q-3 39 15 46`} />
        </g>
      </g>
      <path fill="#e7b876" stroke="#825331" strokeWidth="1.4" d="M6 25 Q12 16 25 23 Q18 32 6 25Z" />
      <path fill="none" stroke="#b17743" d="M10 25 Q15 21 21 24 Q17 27 14 25" />
      <path d="M23 47 Q30 33 29 20" stroke="#866038" strokeWidth="2" fill="none" />
      {leaf(29,23,19,.88,'#75964c')}
      {leaf(28,30,60,.93,'#57794a')}
      {leaf(25,41,77,.78,'#99ac55')}

      {Array.from({length:rows},(_,i)=>(
        <g key={i} transform={`translate(0 ${row*i + 125})`} className="shelf-branch">
          <use href={`#${id}-limb-shape`} />
          <path d="M22 -23 Q20 -5 36 -1 M18 -29 Q16 1 26 5 M16 36 Q17 11 36 9"
            fill="none" stroke="#72462d" strokeWidth="1.3" strokeLinecap="round" />
          <path d="M18 -17 Q18 2 30 4 M21 21 Q25 16 31 14" fill="none" stroke="#d9a265" />
          {i===1 && <g transform="translate(19 -77) rotate(-8)">
            <ellipse rx="5.5" ry="12" fill="#b97e47" stroke="#6b412b" strokeWidth="1.5"/>
            <ellipse rx="3" ry="7" fill="#6b4025" />
            <ellipse rx="1" ry="4" fill="#4b301e" />
          </g>}
          <g fill="none" stroke="#885a32" strokeWidth="1.9" strokeLinecap="round">
            {tips[i]}
          </g>
        </g>
      ))}
      <g transform={`translate(0 ${height})`}>
        <path d="M7 -5 Q20 -10 43 -7 T67 -4 Q29 -1 7 -5" fill="#8e783c" opacity=".22"/>
        <path d="M16 -7 Q23 -14 23 -27 Q26 -12 50 -6 Q41 -5 27 -10 Q22 -6 16 -7" fill="#875334"/>
        {leaf(33,-9,-13,.75,'#688745')}
        {leaf(33,-8,33,1,'#527144')}
        {leaf(37,-7,68,.84,'#89a44d')}
      </g>
    </svg>
  )
})
