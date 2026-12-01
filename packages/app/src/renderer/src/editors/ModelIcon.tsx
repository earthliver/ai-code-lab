import { useCallback, useSyncExternalStore } from 'react'
import type { ProviderKind } from '@efpat/shared/agent'
import { modelFamily } from './modelFamily'
import { readableOn, tabGlyph, type TabIconStyle } from './tabIcon'
import { getChat, subscribeChat } from '../chat/store'
import { useApp } from '../state/app'
import { tokensOf } from '../theme/themes'
import type { ChatParams } from './chat/ChatEditor'

/**
 * Значок модели на вкладке. Вид — из настроек («Оформление» → «Значок вкладки чата»): знак провайдера или
 * инструмента, буква семейства (квадрат — чат, круг — транскрипт) или обычный значок вкладки. Модель в любом виде
 * названа в подсказке. `look` — показать заданный вид, не глядя в настройки (образцы в самих настройках).
 */
export function ModelIcon({ model, provider, shape = 'square', look }: { model?: string | null; provider?: ProviderKind; shape?: 'square' | 'round'; look?: TabIconStyle }) {
  const chosen = useApp((s) => s.settings?.ui.tabIcon)
  const themeStyle = useApp((s) => s.themeStyle)
  const themeKind = useApp((s) => s.themeKind)
  const style = look ?? chosen ?? 'brand'
  const f = style === 'plain' ? null : modelFamily(model, provider)
  if (!f) return <i className={`codicon codicon-${shape === 'round' ? 'book' : 'comment-discussion'}`} />
  const title = model ? `${f.label} · ${model}` : f.label
  const glyph = tabGlyph(style, f)
  if (glyph) {
    // фирменный цвет — такой, чтобы знак читался и на активной, и на неактивной вкладке текущей темы
    const tokens = tokensOf(themeStyle, themeKind)
    const fill = glyph.color ? readableOn(glyph.color, [tokens.tabActiveBg, tokens.tabInactiveBg], tokens.tabActiveFg) : 'currentColor'
    return (
      <span className="model-icon glyph" title={title} aria-label={title} role="img">
        <svg viewBox="0 0 24 24" fill={fill} fillRule="evenodd" aria-hidden="true">
          {glyph.paths.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      </span>
    )
  }
  return (
    <span className={`model-icon ${f.key} ${shape}`} title={title} aria-label={title} role="img">
      {f.letter}
    </span>
  )
}

/** Модель чата: выбранная во вкладке, иначе та, с которой стартовала сессия, иначе модель по умолчанию. */
function chatModel(p: ChatParams): string | undefined {
  const c = getChat(p.chatId)
  return p.model ?? c.info?.model ?? c.builder.session?.model ?? (p.provider === 'claude-subscription' ? (useApp.getState().settings?.chat.model ?? 'opus') : undefined)
}

/** Значок вкладки чата: следит за сессией (модель становится известна после старта, меняется из шапки чата). */
export function ChatModelIcon({ chat, shape = 'square' }: { chat: ChatParams; shape?: 'square' | 'round' }) {
  const model = useSyncExternalStore(
    useCallback((cb: () => void) => subscribeChat(chat.chatId, cb), [chat.chatId]),
    () => chatModel(chat) ?? '',
  )
  return <ModelIcon model={model} provider={chat.provider} shape={shape} />
}
