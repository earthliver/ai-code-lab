// «Объяснить изменения» во вкладке диффа: запрос (что изменилось, сводка для заказчика, проверка или свой) → куда →
// текст с кусками диффа в поле ввода чата. Отправляет человек, как у «Спросить ИИ о выделенном».
import { t } from '@efpat/shared/i18n'
import { basename } from '../files/paths'
import { notify } from '../state/notify'
import { askText } from '../workbench/Dialogs'
import { useQuickInput } from '../workbench/quickStore'
import { insertText, pickChat } from './ask'
import { buildDiffPrompt, diffPresets, type DiffInfo } from './diffPrompt'

/** `info` — снимок диффа на момент нажатия; `cwd` — папка нового чата (дифф с сервера — без неё). */
export function explainDiff(info: DiffInfo | null, cwd?: string): void {
  if (!info) return void notify('info', t('Дифф ещё считается — нажмите через секунду'))
  if (!info.hunks.length) return void notify('info', t('Изменений нет'))
  const go = (title: string, text: string) =>
    pickChat(title, cwd ?? t('папка рабочей области'), false, (chat) => {
      const where = chat?.cwd ?? cwd
      insertText(chat, where, buildDiffPrompt(info, { title, text }, { fileAccess: chat?.fileAccess ?? true, cwd: where }))
    })
  useQuickInput.getState().showPick({
    placeholder: t('Что сделать с изменениями? {file} ({left} → {right})', { file: basename(info.path), left: info.leftLabel, right: info.rightLabel }),
    items: [
      ...diffPresets().map((p) => ({ id: p.id, label: p.label, icon: p.icon, run: () => go(p.label, p.text) })),
      {
        id: 'custom',
        label: t('Свой запрос…'),
        icon: 'comment',
        run: () =>
          void askText(t('Свой запрос'), t('Что сделать с изменениями в «{file}»?', { file: basename(info.path) }), '', undefined, { multiline: true }).then(
            (text) => text?.trim() && go(t('Запрос'), text),
          ),
      },
    ],
  })
}
