// 仅匹配独立标题，不把正文中的提及或普通人物介绍识别成关系图。
export function isMapTitle(value:string){
  return value.length<=90 && /^(?:附[录錄][一二三四五\d]?\s*[：:、]?\s*)?(?:(?:主要|[书書]中)?(?:人物|角色)[关關][系係](?:示意|[网網][络絡]?)?[图圖谱譜表]|(?:人物|家族)[谱譜]系?[图圖]?|家[谱譜][图圖]?|(?:character|relationship|character relationship) (?:map|chart|diagram)|family tree|genealogical (?:tree|chart))$/i.test(value.trim().replace(/^[【《\[]|[】》\]：:]$/g,''))
}
