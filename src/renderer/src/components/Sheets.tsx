import { useEffect, useState } from 'react'
import type {
  AppSettings,
  CategoryBinding,
  DocumentCategory,
  ReaderBackground
} from '@shared/types'
import { zh } from '@shared/strings.zh'
import { Close } from './icons'
import { platform } from '../platform/api'

/** The settings sections, in the order the sheet shows them. */
const SECTIONS: Array<{ id: string; label: string }> = [
  { id: 'general', label: '常规与窗口' },
  { id: 'appearance', label: '外观与主题' },
  { id: 'home', label: '首页与拖拽' },
  { id: 'reading', label: '阅读与批注' },
  { id: 'engine', label: '引擎与诊断' }
]

/** The accent colours offered as one-click presets. */
const THEME_PRESETS = [
  { name: '天依蓝', color: '#66CCFF' },
  { name: '经典蓝', color: '#2563EB' },
  { name: '薄荷青', color: '#39C5BB' },
  { name: '樱花粉', color: '#FB7185' },
  { name: '晴空紫', color: '#8B5CF6' }
]

/** The categories a user can bind, with the label shown beside each. */
const CATEGORY_LABELS: Array<{ key: DocumentCategory; label: string }> = [
  { key: 'ppt', label: '演示文稿' },
  { key: 'pdf', label: 'PDF' },
  { key: 'docx', label: 'Word 文档' },
  { key: 'xls', label: 'Excel 表格' }
]

interface SettingsSheetProps {
  open: boolean
  onClose: () => void
  onSaved: (settings: AppSettings) => void
}

/** Minimal settings sheet: engine override, cache budget, log access. */
export function SettingsSheet({ open, onClose, onSaved }: SettingsSheetProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [section, setSection] = useState('general')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void platform().getSettings().then((value) => {
      if (!cancelled) setSettings(value)
    })
    return () => {
      cancelled = true
    }
  }, [open])

  if (!open) return null

  const patch = async (next: Partial<AppSettings>): Promise<void> => {
    setBusy(true)
    try {
      const saved = await platform().setSettings(next)
      setSettings(saved)
      onSaved(saved)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose} role="presentation">
      <div
        className="sheet"
        data-testid="settings-sheet"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={zh.common.settings}
      >
        <header className="sheet-head">
          <h2>{zh.common.settings}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={zh.common.close}>
            <Close size={16} />
          </button>
        </header>

        <div className="sheet-split">
          <nav className="sheet-nav" aria-label="设置分类">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="sheet-nav-item"
                data-active={section === item.id}
                data-testid={'settings-tab-' + item.id}
                onClick={() => setSection(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="sheet-body" data-section-active={section}>
          <div className="sheet-row" data-section="engine">
            <div>
              <label htmlFor="lo-path">{zh.engine.chooseLoPath}</label>
              <p className="sheet-hint">{settings?.loPathOverride || zh.engine.bundled}</p>
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={async () => {
                  const picked = await platform().pickLoPath()
                  if (!picked) return
                  const status = await platform().setLoPath(picked)
                  setSettings(await platform().getSettings())
                  onSaved(await platform().getSettings())
                  void status
                }}
              >
                选择目录
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy || !settings?.loPathOverride}
                onClick={() => void patch({ loPathOverride: '' })}
              >
                清除
              </button>
            </div>
          </div>

          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="cache-budget">缓存上限</label>
              <p className="sheet-hint">{settings?.cacheBudgetMb ?? 2048} MB</p>
            </div>
            <input
              id="cache-budget"
              type="range"
              min={256}
              max={8192}
              step={256}
              value={settings?.cacheBudgetMb ?? 2048}
              disabled={busy || !settings}
              onChange={(e) => void patch({ cacheBudgetMb: Number(e.target.value) })}
            />
          </div>

          <div className="sheet-row" data-section="reading">
            <div>
              <label htmlFor="nav-position">翻页按钮位置</label>
              <p className="sheet-hint">放映时上一页/下一页放在底栏还是屏幕两侧</p>
            </div>
            <select
              id="nav-position"
              className="sheet-select"
              data-testid="nav-position"
              value={settings?.navButtonPosition ?? 'bottom'}
              disabled={busy || !settings}
              onChange={(e) =>
                void patch({ navButtonPosition: e.target.value === 'side' ? 'side' : 'bottom' })
              }
            >
              <option value="bottom">底栏</option>
              <option value="side">屏幕两侧</option>
            </select>
          </div>

          <div className="sheet-row" data-section="reading">
            <div>
              <label htmlFor="keep-toolbar">写字时底栏常驻</label>
              <p className="sheet-hint">使用画笔或橡皮时不再自动隐藏工具栏</p>
            </div>
            <input
              id="keep-toolbar"
              type="checkbox"
              data-testid="keep-toolbar"
              checked={settings?.keepToolbarInInkMode ?? true}
              disabled={busy || !settings}
              onChange={(e) => void patch({ keepToolbarInInkMode: e.target.checked })}
            />
          </div>

          <div className="sheet-row" data-section="reading">
            <div>
              <label htmlFor="ink-on-exit">退出时的批注</label>
              <p className="sheet-hint">结束放映时如何处理本场新画的笔迹</p>
            </div>
            <select
              id="ink-on-exit"
              className="sheet-select"
              data-testid="ink-on-exit"
              value={settings?.inkOnExit ?? 'ask'}
              disabled={busy || !settings}
              onChange={(e) => {
                const value = e.target.value
                void patch({
                  inkOnExit: value === 'keep' ? 'keep' : value === 'discard' ? 'discard' : 'ask'
                })
              }}
            >
              <option value="ask">每次询问</option>
              <option value="keep">总是保留</option>
              <option value="discard">总是不保留</option>
            </select>
          </div>


          <div className="sheet-row" data-section="reading">
            <div>
              <label htmlFor="palm-threshold">手掌擦除灵敏度</label>
              <p className="sheet-hint">
                接触面积超过 {settings?.palmThreshold ?? 28}px 时按手掌擦除
              </p>
            </div>
            <div className="sheet-actions">
              <input
                id="palm-threshold"
                type="range"
                min={16}
                max={80}
                step={1}
                data-testid="palm-threshold"
                value={settings?.palmThreshold ?? 28}
                disabled={busy || !settings}
                onChange={(e) => void patch({ palmThreshold: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="reading">
            <div>
              <label htmlFor="transitions">幻灯片切换动画</label>
              <p className="sheet-hint">放映翻页时播放转场效果</p>
            </div>
            <input
              id="transitions"
              type="checkbox"
              data-testid="enable-transitions"
              checked={settings?.enableTransitions ?? true}
              disabled={busy || !settings}
              onChange={(e) => void patch({ enableTransitions: e.target.checked })}
            />
          </div>

          {/* One binding per category: a deck is presented, a document is read. */}
          {CATEGORY_LABELS.map(({ key, label }) => {
            const binding = settings?.bindings?.[key]
            const setBinding = (next: Partial<CategoryBinding>): void => {
              if (!settings) return
              void patch({
                bindings: {
                  ...settings.bindings,
                  [key]: { ...binding!, ...next }
                }
              })
            }
            return (
              <div className="sheet-row" data-section="reading" key={key}>
                <div>
                  <label>{label}</label>
                  <p className="sheet-hint">默认视图与工具栏样式</p>
                </div>
                <div className="sheet-actions">
                  <select
                    className="sheet-select"
                    data-testid={'view-mode-' + key}
                    value={binding?.viewMode ?? 'slide'}
                    disabled={busy || !binding}
                    onChange={(e) =>
                      setBinding({
                        viewMode: e.target.value === 'single-column' ? 'single-column' : 'slide'
                      })
                    }
                  >
                    <option value="slide">幻灯片</option>
                    <option value="single-column">单列竖屏</option>
                  </select>
                  <select
                    className="sheet-select"
                    data-testid={'toolbar-style-' + key}
                    value={binding?.toolbarStyle ?? 'bar'}
                    disabled={busy || !binding}
                    onChange={(e) =>
                      setBinding({ toolbarStyle: e.target.value === 'fab' ? 'fab' : 'bar' })
                    }
                  >
                    <option value="bar">标准底栏</option>
                    <option value="fab">悬浮球</option>
                  </select>
                </div>
              </div>
            )
          })}

          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="autostart">开机自启动</label>
              <p className="sheet-hint">
                后台预加载，让课堂上双击文件立即打开。开启后关闭窗口会最小化到托盘，需从托盘菜单完全退出
              </p>
            </div>
            <input
              id="autostart"
              type="checkbox"
              data-testid="autostart"
              checked={settings?.autostart ?? false}
              disabled={busy || !settings}
              onChange={(e) => void patch({ autostart: e.target.checked })}
            />
          </div>

          <div className="sheet-row" data-section="appearance">
            <div>
              <label>主题色</label>
              <p className="sheet-hint">界面强调色，默认天依蓝</p>
            </div>
            <div className="sheet-actions">
              <div className="theme-swatches">
                {THEME_PRESETS.map((preset) => (
                  <button
                    type="button"
                    key={preset.color}
                    className="theme-swatch"
                    style={{ background: preset.color }}
                    title={preset.name}
                    aria-label={preset.name}
                    data-testid={'theme-' + preset.name}
                    data-active={
                      (settings?.themeColor ?? '').toLowerCase() === preset.color.toLowerCase()
                    }
                    disabled={busy || !settings}
                    onClick={() => void patch({ themeColor: preset.color })}
                  />
                ))}
                <input
                  type="color"
                  className="theme-picker"
                  aria-label="自定义主题色"
                  data-testid="theme-custom"
                  value={settings?.themeColor ?? '#66CCFF'}
                  disabled={busy || !settings}
                  onChange={(e) => void patch({ themeColor: e.target.value })}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !settings}
                  onClick={() => void patch({ themeColor: '#66CCFF' })}
                >
                  恢复天依蓝
                </button>
              </div>
            </div>
          </div>



          <div className="sheet-row" data-section="appearance">
            <div>
              <label htmlFor="toolbar-color">悬浮球配色</label>
              <p className="sheet-hint">单独设置工具栏颜色，留空跟随主题色</p>
            </div>
            <div className="sheet-actions">
              <input
                type="color"
                className="theme-picker"
                aria-label="悬浮球颜色"
                data-testid="toolbar-color"
                value={settings?.toolbarThemeColor || settings?.themeColor || '#66CCFF'}
                disabled={busy || !settings}
                onChange={(e) => void patch({ toolbarThemeColor: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                disabled={busy || !settings || !settings.toolbarThemeColor}
                onClick={() => void patch({ toolbarThemeColor: '' })}
              >
                跟随主题
              </button>
            </div>
          </div>
          <div className="sheet-row" data-section="appearance">
            <div>
              <label htmlFor="reader-bg">阅读区背景</label>
              <p className="sheet-hint">文档纸面背后的底色</p>
            </div>
            <div className="sheet-actions">
              <select
                id="reader-bg"
                className="sheet-select"
                data-testid="reader-bg"
                value={settings?.readerBackground ?? 'follow-theme'}
                disabled={busy || !settings}
                onChange={(e) =>
                  void patch({ readerBackground: e.target.value as ReaderBackground })
                }
              >
                <option value="follow-theme">跟随主题色</option>
                <option value="grey">浅灰护眼</option>
                <option value="white">纯白</option>
                <option value="night">深色夜间</option>
                <option value="custom">自定义</option>
              </select>
              {settings?.readerBackground === 'custom' && (
                <input
                  type="color"
                  className="theme-picker"
                  aria-label="自定义阅读区背景"
                  data-testid="reader-bg-custom"
                  value={settings.readerBackgroundCustom || '#eef0f4'}
                  disabled={busy}
                  onChange={(e) => void patch({ readerBackgroundCustom: e.target.value })}
                />
              )}
            </div>
          </div>
          <div className="sheet-row" data-section="home">
            <div>
              <label htmlFor="home-mode">首页</label>
              <p className="sheet-hint">内置首页，或用你自己的 HTML 替换</p>
            </div>
            <select
              id="home-mode"
              className="sheet-select"
              data-testid="home-mode"
              value={settings?.home?.mode ?? 'builtin'}
              disabled={busy || !settings}
              onChange={(e) =>
                void patch({
                  home: {
                    ...settings!.home,
                    mode: e.target.value === 'custom-html' ? 'custom-html' : 'builtin'
                  }
                })
              }
            >
              <option value="builtin">内置首页</option>
              <option value="custom-html">自定义 HTML</option>
            </select>
          </div>

          {settings?.home?.mode === 'custom-html' ? (
            <div className="sheet-row" data-section="home">
              <div>
                <label>首页文件</label>
                <p className="sheet-hint">
                  {settings.home.customHtmlPath || '未选择，将回退到内置首页'}
                </p>
              </div>
              <div className="sheet-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  data-testid="home-pick-html"
                  onClick={() =>
                    void (async () => {
                      const picked = await platform().pickHomeHtml()
                      if (picked) await patch({ home: { ...settings.home, customHtmlPath: picked } })
                    })()
                  }
                >
                  选择 HTML
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="sheet-row" data-section="general">
                <div>
                  <label htmlFor="home-title">首页标题</label>
                  <p className="sheet-hint">留空使用默认「洛 映」</p>
                </div>
                <input
                  id="home-title"
                  className="sheet-input"
                  data-testid="home-title"
                  value={settings?.home?.title ?? ''}
                  disabled={busy || !settings}
                  onChange={(e) => void patch({ home: { ...settings!.home, title: e.target.value } })}
                />
              </div>

              <div className="sheet-row" data-section="general">
                <div>
                  <label htmlFor="home-subtitle">首页提示语</label>
                  <p className="sheet-hint">留空使用默认文案</p>
                </div>
                <input
                  id="home-subtitle"
                  className="sheet-input"
                  data-testid="home-subtitle"
                  value={settings?.home?.subtitle ?? ''}
                  disabled={busy || !settings}
                  onChange={(e) =>
                    void patch({ home: { ...settings!.home, subtitle: e.target.value } })
                  }
                />
              </div>

              <div className="sheet-row" data-section="home">
                <div>
                  <label>首页角色图</label>
                  <p className="sheet-hint">静止图与拖入文件时的期待图</p>
                </div>
                <div className="sheet-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-testid="home-pick-idle"
                    onClick={() =>
                      void (async () => {
                        const picked = await platform().pickImage()
                        if (picked) await patch({ home: { ...settings!.home, idleImagePath: picked } })
                      })()
                    }
                  >
                    静止图
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    data-testid="home-pick-drag"
                    onClick={() =>
                      void (async () => {
                        const picked = await platform().pickImage()
                        if (picked) await patch({ home: { ...settings!.home, dragImagePath: picked } })
                      })()
                    }
                  >
                    拖拽图
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      void patch({
                        home: { ...settings!.home, idleImagePath: '', dragImagePath: '' }
                      })
                    }
                  >
                    还原默认
                  </button>
                </div>
              </div>
            </>
          )}


          <div className="sheet-row" data-section="engine">
            <div>
              <label>诊断</label>
              <p className="sheet-hint">日志与缓存目录</p>
            </div>
            <div className="sheet-actions">
              <button type="button" className="btn" onClick={() => void platform().openLog()}>
                {zh.common.openLog}
              </button>
              <button type="button" className="btn" onClick={() => void platform().revealCache()}>
                {zh.common.revealCache}
              </button>
            </div>
          </div>
          </div>
        </div>
      </div>
    </div>
  )
}