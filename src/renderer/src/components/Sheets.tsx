import { useEffect, useState } from 'react'
import type {
  AppSettings,
  AutoHideConfig,
  AutoHideMode,
  CategoryBinding,
  DocumentCategory,
  EngineStatus,
  ReaderBackground,
  UiFontSize
} from '@shared/types'
import {
  DEFAULT_SIDE_NAV_AUTO_HIDE,
  DEFAULT_TOOLBAR_AUTO_HIDE,
  pptxEngineOf
} from '@shared/types'
import { zh } from '@shared/strings.zh'
import { Close } from './icons'
import { filterAutoHideInput, parseAutoHideDraft } from '../lib/auto-hide'
import { platform } from '../platform/api'
import { DEFAULT_NAV_POSITION } from '../store'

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

/** The auto-hide choices offered for one piece of chrome, in the order shown. */
const AUTO_HIDE_CHOICES: Array<{ value: AutoHideMode; label: string }> = [
  { value: 'never', label: '永不隐藏' },
  { value: 'delay', label: '定时隐藏' },
  { value: 'always', label: '始终隐藏' }
]

/**
 * One auto-hide row: a three-way choice, plus the delay when the choice needs one.
 *
 * The seconds field only exists while "定时隐藏" is selected. Rendering it always and
 * disabling it would leave a dead control on screen for two of the three modes, and the
 * number it holds means nothing in those modes anyway.
 */
function AutoHideRow(props: {
  id: string
  label: string
  hint: string
  value: AutoHideConfig
  disabled: boolean
  onChange: (next: AutoHideConfig) => void
}): React.ReactElement {
  const { id, label, hint, value, disabled, onChange } = props
  /**
   * The delay as it is being typed, before it is committed.
   *
   * A controlled input bound straight to the saved value cannot be edited: clearing the
   * field would read as 0, clamp to the minimum, and write that back before the user got
   * as far as the second digit. Keeping a draft and committing on blur or Enter is how
   * the page-jump field in the toolbar already works, and it has the further advantage
   * that a burst of typing costs one save rather than one per keystroke.
   */
  const [draft, setDraft] = useState(String(value.seconds))
  const [editing, setEditing] = useState(false)
  // Follow the saved value when it changes from outside, but never while the field is
  // focused: that is what would overwrite a half-typed number.
  useEffect(() => {
    if (!editing) setDraft(String(value.seconds))
  }, [value.seconds, editing])

  const commit = (): void => {
    setEditing(false)
    // Rust clamps too; this one exists so the field never shows a number it refused, and so
    // an empty field leaves the saved delay alone instead of silently becoming the minimum.
    const seconds = parseAutoHideDraft(draft, value.seconds)
    setDraft(String(seconds))
    if (seconds !== value.seconds) onChange({ ...value, seconds })
  }

  return (
    <div className="sheet-row" data-section="reading">
      <div>
        <label htmlFor={id}>{label}</label>
        <p className="sheet-hint">{hint}</p>
      </div>
      <div className="sheet-actions">
        <select
          id={id}
          className="sheet-select"
          data-testid={id}
          value={value.mode}
          disabled={disabled}
          onChange={(e) => {
            const mode = e.target.value
            onChange({
              ...value,
              mode: mode === 'always' ? 'always' : mode === 'delay' ? 'delay' : 'never'
            })
          }}
        >
          {AUTO_HIDE_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        {value.mode === 'delay' ? (
          // Inline styles rather than a new class: the stylesheet is shared with two other
          // in-flight tasks, and this is a two-property layout, not a design decision.
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="text"
              inputMode="numeric"
              className="sheet-select"
              data-testid={id + "-seconds"}
              style={{ width: '4.5em' }}
              value={draft}
              disabled={disabled}
              aria-label={label + "的秒数"}
              onChange={(e) => {
                setEditing(true)
                setDraft(filterAutoHideInput(e.target.value))
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commit()
                } else if (e.key === 'Escape') {
                  // Reverts the field only. Escape also means "leave the show", so it
                  // must not travel past the settings sheet.
                  e.preventDefault()
                  e.stopPropagation()
                  setDraft(String(value.seconds))
                  setEditing(false)
                }
              }}
              onBlur={commit}
            />
            秒
          </span>
        ) : null}
      </div>
    </div>
  )
}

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
  /** Which engine is actually in use, so the uninstall button only offers what is ours. */
  const [engine, setEngine] = useState<EngineStatus | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void platform().getSettings().then((value) => {
      if (!cancelled) setSettings(value)
    })
    // Asked for only when the sheet opens, and a failure is not an error: the engine
    // status is an optional extra here, and the rest of the sheet works without it.
    void platform()
      .engineStatus()
      .then((value) => {
        if (!cancelled) setEngine(value)
      })
      .catch(() => {
        // Leave it unknown; the uninstall row simply does not appear.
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

          {/* Only offered when the engine in use is the one this app downloaded. A
              bundled engine, a user-chosen path and a system install are not ours to
              delete, so the button would either do nothing or break the app. */}
          {engine?.origin === 'installed' && (
            <div className="sheet-row" data-section="engine">
              <div>
                <label>兼容引擎</label>
                <p className="sheet-hint">
                  已下载到本地，删除后需重新下载才能打开旧格式
                </p>
              </div>
              <div className="sheet-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid="uninstall-engine"
                  disabled={busy}
                  onClick={() =>
                    void (async () => {
                      setBusy(true)
                      try {
                        const next = await platform().uninstallEngine()
                        setEngine(next)
                      } catch {
                        // The shell refused; the status shown is still the truth.
                        setEngine(await platform().engineStatus())
                      } finally {
                        setBusy(false)
                      }
                    })()
                  }
                >
                  卸载兼容引擎
                </button>
              </div>
            </div>
          )}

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
              value={settings?.navButtonPosition ?? DEFAULT_NAV_POSITION}
              disabled={busy || !settings}
              onChange={(e) =>
                void patch({ navButtonPosition: e.target.value === 'side' ? 'side' : 'bottom' })
              }
            >
              <option value="side">屏幕两侧</option>
              <option value="bottom">底栏</option>
            </select>
          </div>

          {/* The side paging buttons only exist when they are on the sides, so a
              setting about hiding them would be a control that does nothing in the
              bottom layout. Shown only where it applies. */}
          {settings?.navButtonPosition === 'side' ? (
            <AutoHideRow
              id="side-nav-auto-hide"
              label="侧边翻页按钮自动隐藏"
              hint="放映时屏幕两侧的上一页/下一页何时收起"
              value={settings.sideNavAutoHide ?? DEFAULT_SIDE_NAV_AUTO_HIDE}
              disabled={busy || !settings}
              onChange={(next) => void patch({ sideNavAutoHide: next })}
            />
          ) : null}

          <AutoHideRow
            id="toolbar-auto-hide"
            label="底栏自动隐藏"
            hint="放映时底部工具栏何时收起"
            value={settings?.toolbarAutoHide ?? DEFAULT_TOOLBAR_AUTO_HIDE}
            disabled={busy || !settings}
            onChange={(next) => void patch({ toolbarAutoHide: next })}
          />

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

          {/*
            The PPTX rendering engine.

            A select rather than a checkbox because there are two engines, not a feature
            to switch on: "off" would misdescribe what the built-in one is. The built-in
            engine stays first and stays the default — the library-backed one still drops
            run highlights, so offering it as the default would hand every user that gap
            without their asking for it.

            The hint says the change needs a reopen because it does: the deck is already
            parsed by the time this sheet is reachable, so swapping engines would mean
            re-parsing and losing the current page.
          */}
          <div className="sheet-row" data-section="engine">
            <div>
              <label htmlFor="pptx-engine">PPTX 渲染引擎</label>
              <p className="sheet-hint">
                react-pptx 为默认引擎；内置引擎为轻量旧版，可作备选。切换后需重新打开演示文稿生效。
              </p>
            </div>
            <select
              id="pptx-engine"
              className="sheet-select"
              data-testid="pptx-engine"
              value={pptxEngineOf(settings?.pptxEngine)}
              disabled={busy || !settings}
              onChange={(e) => void patch({ pptxEngine: pptxEngineOf(e.target.value) })}
            >
              <option value="react-pptx">react-pptx（默认）</option>
              <option value="native">内置引擎（轻量旧版，备选）</option>
            </select>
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
              <label htmlFor="ui-font-size">界面字体大小</label>
              <p className="sheet-hint">影响按钮、标签等界面文字，不影响文档与幻灯片</p>
            </div>
            <div className="sheet-actions">
              <select
                id="ui-font-size"
                className="sheet-select"
                data-testid="ui-font-size"
                value={settings?.uiFontSize ?? 'normal'}
                disabled={busy || !settings}
                onChange={(e) => void patch({ uiFontSize: e.target.value as UiFontSize })}
              >
                <option value="small">小（13px）</option>
                <option value="normal">标准（14px）</option>
                <option value="large">大（16px）</option>
              </select>
            </div>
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