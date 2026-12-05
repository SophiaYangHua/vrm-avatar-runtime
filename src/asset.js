// 部署基路径：开发时为 '/'，构建到 GitHub Pages 子路径时为 '/<仓库名>/'
const BASE = (import.meta.env && import.meta.env.BASE_URL) || '/';

/**
 * 把 '/model.vrm' 这类以斜杠开头的资源路径转成随部署基路径变化的地址。
 * 静态部署到子路径时，直接用绝对路径会指向域名根目录导致 404。
 */
export function asset(path) {
  return BASE.replace(/\/+$/, '') + '/' + String(path).replace(/^\/+/, '');
}
