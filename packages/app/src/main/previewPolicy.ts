// Политика протокола превью efpat-preview — без electron, чтобы покрыть юнит-тестом (F4).
// Решает, какой CSP поставить ответу и какие файлы не отдавать.
import { isSecretName } from '@efpat/shared/openable'

/** CSP HTML-документа превью: свои файлы, inline-скрипты отчётов; внешние адреса — только по переключателю. */
export function previewCsp(allowExternal: boolean, frameAncestors: string): string {
  const ext = allowExternal ? ' https:' : ''
  return [
    `default-src efpat-preview: data: blob: 'unsafe-inline' 'unsafe-eval'${ext}`,
    `img-src efpat-preview: data: blob:${ext}`,
    `font-src efpat-preview: data:${ext}`,
    `connect-src efpat-preview:${ext}`,
    `frame-ancestors ${frameAncestors}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

/** CSP для не-HTML (например .svg/.xml, если их откроют документом): без скриптов и сети. */
export const STRICT_CSP = ["default-src 'none'", 'img-src data: efpat-preview:', "style-src 'unsafe-inline'", 'font-src data: efpat-preview:', 'sandbox'].join('; ')

/**
 * Имена, которые протокол превью не отдаёт, даже если лежат рядом с просматриваемым файлом. Список общий со ссылками
 * в ответах (`@efpat/shared/openable`): там такой файл открывается только после вопроса.
 */
export function isDeniedName(name: string): boolean {
  return isSecretName(name)
}

/**
 * «Выбрать элемент» в превью HTML (адрес с `efpat-pick=1`): наведение подсвечивает элемент, щелчок не срабатывает у
 * страницы, а отправляет окну селектор, текст и начало разметки элемента (postMessage). Окно принимает только эти
 * строки и только из своего iframe — подделка страницей ничего, кроме текста в поле ввода, не даёт.
 */
export const PICKER_SCRIPT = `(function(){
var last=null,prev='';
function sel(el){var p=[];while(el&&el.nodeType===1&&p.length<8){if(el.id){p.unshift('#'+CSS.escape(el.id));break}
var t=el.tagName.toLowerCase(),i=1,s=el;while((s=s.previousElementSibling))if(s.tagName===el.tagName)i++;
p.unshift(t+(i>1?':nth-of-type('+i+')':''));if(t==='body')break;el=el.parentElement}return p.join(' > ')}
document.addEventListener('mouseover',function(e){if(last)last.style.outline=prev;last=e.target;prev=last.style.outline;last.style.outline='2px solid #e8a33d'},true);
document.addEventListener('click',function(e){e.preventDefault();e.stopPropagation();var el=e.target;
parent.postMessage({efpatPick:1,selector:sel(el),text:String(el.innerText||'').trim().slice(0,500),html:String(el.outerHTML||'').slice(0,800)},'*')},true);
})();`

/** Подложить скрипт выбора элемента в HTML: перед последним `</body>`, а без него — в конец. */
export function withPicker(html: string): string {
  const tag = `<script>${PICKER_SCRIPT}</script>`
  const i = html.toLowerCase().lastIndexOf('</body>')
  return i >= 0 ? html.slice(0, i) + tag + html.slice(i) : html + tag
}

/** CSP для ответа по расширению файла: HTML — previewCsp, svg/xml — строгий, остальное — без CSP (инертно). */
export function cspForFile(file: string, allowExternal: boolean, frameAncestors: string): string | null {
  if (/\.html?$/i.test(file)) return previewCsp(allowExternal, frameAncestors)
  if (/\.(svg|xml|xhtml)$/i.test(file)) return STRICT_CSP
  return null
}
