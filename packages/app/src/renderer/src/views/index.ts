import { t } from '@efpat/shared/i18n'
import { registerViewContainer } from './registry'
import { ExplorerView } from './ExplorerView'
import { ChatsView } from './ChatsView'
import { SkillsView } from '../skills/SkillsView'
import { GitView } from '../git/GitView'
import { changeCount, useGit } from '../git/store'

registerViewContainer({
  id: 'explorer',
  title: t('Проводник'),
  icon: 'files',
  order: 10,
  component: ExplorerView,
  command: 'workbench.view.explorer',
})
// чаты приложения и история Claude Code — одна панель (раньше «История» и «Чаты» были отдельно; id 'history' — псевдоним)
registerViewContainer({
  id: 'chats',
  title: t('Чаты'),
  icon: 'comment-discussion',
  order: 20,
  command: 'workbench.view.chats',
  component: ChatsView,
})
registerViewContainer({
  id: 'git',
  title: 'Git',
  icon: 'source-control',
  order: 30,
  command: 'workbench.view.git',
  component: GitView,
  useBadge: () => useGit((s) => s.repos.reduce((n, r) => n + changeCount(r.status), 0)) || undefined,
})
registerViewContainer({
  id: 'skills',
  title: t('Скилы'),
  icon: 'library',
  order: 50,
  command: 'workbench.view.skills',
  component: SkillsView,
})
