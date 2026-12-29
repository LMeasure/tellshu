import { useEffect, useState } from 'react'
import { ExternalLink, Languages } from 'lucide-react'
import { Card, CardBody } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { getTranslationAttribution } from '@/data/translationClient'

/**
 * 翻译语料署名：文案取自 data/translation/v1/manifest.json，
 * 不在代码里硬编码版权信息（与词库署名同一原则）。
 */
export function TranslationAttribution() {
  const [info, setInfo] = useState<Awaited<
    ReturnType<typeof getTranslationAttribution>
  >>(null)

  useEffect(() => {
    void getTranslationAttribution().then(setInfo)
  }, [])

  if (!info) return null

  return (
    <Card>
      <CardBody className="space-y-2">
        <div className="flex items-center gap-2 text-base font-semibold">
          <Languages className="h-5 w-5 text-primary" /> 本地翻译语料
        </div>
        <div className="text-sm">{info.source}</div>
        <div className="flex flex-wrap gap-2">
          <Badge className="bg-primary/10 text-primary">{info.license}</Badge>
          {Number.isFinite(info.pairs) ? (
            <Badge>{info.pairs.toLocaleString('zh-CN')} 句对</Badge>
          ) : null}
          {info.un_pairs ? <Badge>联合国语料 {info.un_pairs.toLocaleString('zh-CN')} 对</Badge> : null}
        </div>
        {info.citation && (
          <p className="text-xs leading-relaxed text-muted-foreground">引用：{info.citation}</p>
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          逐句署名随语料一起保存在本地，每条译文在阅读页和 PDF 阅读页可查看。只做精确匹配，
          查不到会显示「未收录」，不用近似句冒充译文。
        </p>
        <a
          href="https://creativecommons.org/licenses/by/2.0/fr/"
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-xs text-primary"
        >
          查看协议全文 <ExternalLink className="h-3 w-3" />
        </a>
      </CardBody>
    </Card>
  )
}
