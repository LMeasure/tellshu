import { useNavigate } from 'react-router-dom'
import { Settings, CalendarDays } from 'lucide-react'
import { SearchDock } from './SearchDock'
import { SyncIndicator } from '@/components/sync/SyncIndicator'
import { cn } from '@/lib/utils'

export function DesktopTopBar({ className, showSearch=true }: { className?:string; showSearch?:boolean }) {
  const navigate=useNavigate()
  return <header className={cn('desk-top',className)}>
    <div className="min-w-0 flex-1">{showSearch && <SearchDock variant="topbar"/>}</div>
    <span className="desk-date"><CalendarDays size={16}/>{new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'})}</span>
    <SyncIndicator inline/>
    <button aria-label="设置" title="设置" onClick={()=>navigate('/settings')}><Settings size={19}/></button>
  </header>
}
