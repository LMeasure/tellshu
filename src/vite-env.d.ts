/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * 词库数据基址，末尾需带 `/`。
   * 留空则回退到同源 `${BASE_URL}data/linguabase/v1/`（由 vite 中间件直出本地 data/）。
   * 生产目标：https://data.tallshu.com/linguabase/v1/ （Cloudflare 代理的自定义域名）。
   * 与翻译语料的 VITE_TRANSLATION_BASE_URL 分开。跨域时 CORS 允许 https://tallshu.com。
   */
  readonly VITE_DATA_BASE_URL?: string

  /**
   * 数据版本目录名，默认 `v1`。数据路径形如 `<base>data/linguabase/<版本>/`。
   * 发新版数据：上传 `linguabase/v2/` 后把此值改成 `v2` 重新部署，
   * 老客户端继续读 v1，可灰度可回滚。改它需要重新构建。
   */
  readonly VITE_DATA_VERSION?: string

  /**
   * 英中句对分片基址，末尾需带 `/`。
   * 留空则回退到同源 `${BASE_URL}data/translation/v1/`。
   * 与词库的 VITE_DATA_BASE_URL 分开，不要指到 linguabase/。
   * 运行期可用 `window.__SHUSHU_TRANSLATION_BASE__` 覆盖，不必重新构建。
   * 生产示例：https://data.tallshu.com/translation/v1/
   */
  readonly VITE_TRANSLATION_BASE_URL?: string
}

interface Window {
  /** 运行期覆盖数据基址（不重新构建即可换数据源），见 src/data/dataClient.ts */
  __SHUSHU_DATA_BASE__?: string
  /** 运行期覆盖翻译语料基址，见 src/data/translationClient.ts */
  __SHUSHU_TRANSLATION_BASE__?: string
}
