// Навигация вкладки «Настройки»: группы и разделы справа; при прокрутке остаётся на месте. Щелчок по разделу
// раскрывает его и прокручивает к нему (поиск при этом сбрасывается), раздел у верха вкладки подсвечен.
import { useEffect, useState, type RefObject } from 'react'
import { t } from '@efpat/shared/i18n'
import { goToSection, headHeight, navModel, useSettingsSections } from './settingsSections'

export function SettingsNav({ scroller }: { scroller: RefObject<HTMLDivElement | null> }) {
  const groups = navModel()
  const [active, setActive] = useState<string | null>(null)
  // раскрытие раздела и поиск меняют высоту без прокрутки — подсветку пересчитываем и по ним
  const open = useSettingsSections((st) => st.open)
  const query = useSettingsSections((st) => st.query)

  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const update = () => {
      // спрятанные поиском разделы не считаются
      const shown = [...box.querySelectorAll<HTMLElement>('.settings-section')].filter((el) => el.offsetParent !== null)
      const top = box.getBoundingClientRect().top + headHeight(box) + 24
      let cur = shown[0]
      for (const el of shown) {
        if (el.getBoundingClientRect().top > top) break
        cur = el
      }
      // вкладку докрутили до конца: последний раздел до верха не доходит, но читают уже его
      if (shown.length && box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) cur = shown[shown.length - 1]
      setActive(cur ? cur.id.replace(/^settings-/, '') : null)
    }
    const frame = requestAnimationFrame(update)
    box.addEventListener('scroll', update, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      box.removeEventListener('scroll', update)
    }
  }, [scroller, open, query])

  return (
    <nav className="settings-nav" aria-label={t('Разделы настроек')}>
      {groups.map((g) => (
        <div key={g.id} className="settings-nav-group">
          <button className="settings-nav-row group" onClick={() => goToSection(`group-${g.id}`, false)}>
            {g.title}
          </button>
          {g.sections.map((sec) => (
            <button key={sec.id} className={'settings-nav-row' + (active === sec.id ? ' active' : '')} aria-current={active === sec.id ? 'true' : undefined} onClick={() => goToSection(sec.id)}>
              {sec.title}
            </button>
          ))}
        </div>
      ))}
    </nav>
  )
}
