import { Fragment, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type {
  AppSettings,
  AutoHideConfig,
  AutoHideMode,
  CategoryBinding,
  DataRootInfo,
  DocumentCategory,
  FontPackInfo,
  FixedWindowSize,
  ReaderBackground,
  ShowStartMode,
  UiFontSize,
  UpdateStatus
} from '@shared/types'
import {
  clampFixedWindowSize,
  clampWindowDimension,
  DEFAULT_FIXED_WINDOW_SIZE,
  DEFAULT_SIDE_NAV_AUTO_HIDE,
  DEFAULT_TOOLBAR_AUTO_HIDE,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH
} from '@shared/types'
import { zh } from '@shared/strings.zh'
import { Close } from './icons'
import { filterAutoHideInput, parseAutoHideDraft } from '../lib/auto-hide'
import { platform } from '../platform/api'
import { DEFAULT_NAV_POSITION } from '../store'
import {
  loadSettingsDraft,
  saveSettingsDraft,
  settingsDraftIsDirty,
  settingsDraftIsSaving,
  subscribeSettingsDraft,
  updateSettingsDraft
} from '../lib/settings-draft'

/** The settings sections, in the order the sheet shows them. */
const SECTIONS: Array<{ id: string; label: string }> = [
  { id: 'general', label: '常规与窗口' },
  { id: 'appearance', label: '外观与主题' },
  { id: 'home', label: '首页与拖拽' },
  { id: 'reading', label: '阅读与批注' },
  { id: 'engine', label: '引擎与诊断' },
  { id: 'update', label: '更新' }
]

/** The accent colours offered as one-click presets. */
const THEME_PRESETS = [
  { name: '天依蓝', color: '#66CCFF' },
  { name: '中V青', color: '#00B8A9' },
  { name: '中V珊瑚', color: '#F06C6C' },
  { name: '中V蓝', color: '#3B82F6' },
  { name: '中V金', color: '#D99A24' },
  { name: '中V墨绿', color: '#168A73' }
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

/** The choices for a per-category override of one auto-hide schedule. */
const OVERRIDE_MODES: Array<{ value: AutoHideMode | 'default'; label: string }> = [
  { value: 'default', label: '跟随默认' },
  { value: 'never', label: '永不隐藏' },
  { value: 'delay', label: '定时隐藏' },
  { value: 'always', label: '始终隐藏' }
]

/**
 * One per-category chrome override row.
 *
 * The app-wide rows above are the defaults; a category that has never chosen anything
 * shows "跟随默认" and stores no value at all, so an older settings file keeps behaving
 * exactly as it did.
 */
function OverrideAutoHideRow(props: {
  id: string
  label: string
  value: AutoHideConfig | undefined
  fallback: AutoHideConfig
  disabled: boolean
  onChange: (next: AutoHideConfig | undefined) => void
}): React.ReactElement {
  const { id, label, value, fallback, disabled, onChange } = props
  const effective = value ?? fallback
  const [draft, setDraft] = useState(String(effective.seconds))
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setDraft(String(effective.seconds))
  }, [effective.seconds, editing])

  const commit = (): void => {
    setEditing(false)
    if (!value) return
    const seconds = parseAutoHideDraft(draft, effective.seconds)
    setDraft(String(seconds))
    if (seconds !== value.seconds) onChange({ ...value, seconds })
  }

  return (
    <div className="sheet-row sheet-row-compact" data-section="reading">
      <div>
        <label htmlFor={id}>{label}</label>
      </div>
      <div className="sheet-actions">
        <select
          id={id}
          className="sheet-select"
          data-testid={id}
          value={value ? value.mode : 'default'}
          disabled={disabled}
          onChange={(e) => {
            const mode = e.target.value
            if (mode === 'default') {
              onChange(undefined)
              return
            }
            onChange({
              ...(value ?? fallback),
              mode: mode === 'always' ? 'always' : mode === 'delay' ? 'delay' : 'never'
            })
          }}
        >
          {OVERRIDE_MODES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        {effective.mode === 'delay' && value ? (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              type="text"
              inputMode="numeric"
              className="sheet-select"
              data-testid={id + '-seconds'}
              style={{ width: '4.5em' }}
              value={draft}
              disabled={disabled}
              aria-label={label + '的秒数'}
              onChange={(e) => {
                setEditing(true)
                setDraft(filterAutoHideInput(e.target.value))
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commit()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setDraft(String(effective.seconds))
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

/**
 * The fixed-window rows: a switch, the two numbers, and the unminimize child.
 *
 * The numbers are drafts committed on blur or Enter, the same way the auto-hide delay works:
 * a controlled input bound straight to the saved value cannot be edited, because clearing the
 * field would read as 0, clamp to the minimum, and write that back before the second digit.
 * The children are only shown while the fixed-window switch is on, so off really means off.
 */
function FixedWindowRows(props: {
  value: FixedWindowSize
  disabled: boolean
  onChange: (next: FixedWindowSize) => void
}): React.ReactElement {
  const { value, disabled, onChange } = props
  const [widthDraft, setWidthDraft] = useState(String(value.width))
  const [heightDraft, setHeightDraft] = useState(String(value.height))
  const [xDraft, setXDraft] = useState(value.x == null ? '' : String(value.x))
  const [yDraft, setYDraft] = useState(value.y == null ? '' : String(value.y))
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) {
      setWidthDraft(String(value.width))
      setHeightDraft(String(value.height))
      setXDraft(value.x == null ? '' : String(value.x))
      setYDraft(value.y == null ? '' : String(value.y))
    }
  }, [value.width, value.height, value.x, value.y, editing])

  const applyDrafts = (
    nextWidth: string,
    nextHeight: string,
    nextX: string,
    nextY: string
  ): void => {
    setEditing(false)
    const parsedWidth = Number.parseInt(nextWidth, 10)
    const parsedHeight = Number.parseInt(nextHeight, 10)
    // An empty or unreadable field keeps the saved number rather than silently becoming the
    // minimum; Rust clamps anything the draft did produce.
    const width = Number.isFinite(parsedWidth)
      ? clampWindowDimension(parsedWidth, MIN_WINDOW_WIDTH)
      : value.width
    const height = Number.isFinite(parsedHeight)
      ? clampWindowDimension(parsedHeight, MIN_WINDOW_HEIGHT)
      : value.height
    const parsedX = nextX.trim() === '' ? null : Number.parseInt(nextX, 10)
    const parsedY = nextY.trim() === '' ? null : Number.parseInt(nextY, 10)
    const x = Number.isFinite(parsedX) ? parsedX : null
    const y = Number.isFinite(parsedY) ? parsedY : null
    setWidthDraft(String(width))
    setHeightDraft(String(height))
    setXDraft(x == null ? '' : String(x))
    setYDraft(y == null ? '' : String(y))
    if (
      width !== value.width || height !== value.height ||
      x !== (value.x ?? null) || y !== (value.y ?? null)
    ) {
      onChange(clampFixedWindowSize({ ...value, width, height, x, y }))
    }
  }

  const commit = (): void => applyDrafts(widthDraft, heightDraft, xDraft, yDraft)

  const takeCurrent = async (which: 'width' | 'height' | 'x' | 'y'): Promise<void> => {
    try {
      const geometry = await platform().getCurrentWindowGeometry()
      // Commit the value immediately instead of waiting for a blur that never comes when
      // the user clicks the save FAB directly after this button. Previously the picked
      // X/Y stayed only in local drafts and vanished after saving/reopening settings.
      const nextWidth = which === 'width' ? String(geometry.width) : widthDraft
      const nextHeight = which === 'height' ? String(geometry.height) : heightDraft
      const nextX =
        which === 'x' ? (geometry.x == null ? '' : String(geometry.x)) : xDraft
      const nextY =
        which === 'y' ? (geometry.y == null ? '' : String(geometry.y)) : yDraft
      applyDrafts(nextWidth, nextHeight, nextX, nextY)
    } catch {
      // Browser harness or a host without window geometry leaves the field alone.
    }
  }

  const numberField = (
    id: string,
    label: string,
    draft: string,
    setDraft: (next: string) => void,
    allowNegative = false,
    take?: 'width' | 'height' | 'x' | 'y'
  ): React.ReactElement => (
    <div className="sheet-row" data-section="general">
      <div>
        <label htmlFor={id}>{label}</label>
      </div>
      <div className="sheet-actions">
        <input
          id={id}
          type="text"
          inputMode="numeric"
          className="sheet-select"
          data-testid={id}
          style={{ width: '5.5em' }}
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            setEditing(true)
            setDraft(e.target.value.replace(allowNegative ? /[^0-9-]/g : /[^0-9]/g, ''))
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commit()
            } else if (e.key === 'Escape') {
              // Reverts this field only. Escape also leaves a show, so it must not travel on.
              e.preventDefault()
              e.stopPropagation()
              setWidthDraft(String(value.width))
              setHeightDraft(String(value.height))
              setXDraft(value.x == null ? '' : String(value.x))
              setYDraft(value.y == null ? '' : String(value.y))
              setEditing(false)
            }
          }}
          onBlur={commit}
        />
        {take ? (
          <button
            type="button"
            className="btn"
            data-testid={id + '-current'}
            title="取当前值"
            disabled={disabled}
            onClick={() => void takeCurrent(take)}
          >
            ⌖
          </button>
        ) : null}
      </div>
    </div>
  )

  return (
    <>
      {numberField('fixed-window-width', '固定宽度', widthDraft, setWidthDraft, false, 'width')}
      {numberField('fixed-window-height', '固定高度', heightDraft, setHeightDraft, false, 'height')}
      {numberField('fixed-window-x', '固定 X 坐标', xDraft, setXDraft, true, 'x')}
      {numberField('fixed-window-y', '固定 Y 坐标', yDraft, setYDraft, true, 'y')}
      <div className="sheet-row" data-section="general">
        <div>
          <label htmlFor="fixed-window-unminimize">最小化恢复后重新应用</label>
          <p className="sheet-hint">从最小化恢复时，把窗口按上面的尺寸摆回来</p>
        </div>
        <div className="sheet-actions">
          <input
            id="fixed-window-unminimize"
            type="checkbox"
            data-testid="fixed-window-unminimize"
            checked={value.applyOnUnminimize}
            disabled={disabled}
            onChange={(e) =>
              onChange(clampFixedWindowSize({ ...value, applyOnUnminimize: e.target.checked }))
            }
          />
        </div>
      </div>
    </>
  )
}

interface SettingsSheetProps {
  open: boolean
  /** Rendered inside its own tab instead of as a modal over the document. */
  embedded?: boolean
  onClose: () => void
  onSaved: (settings: AppSettings) => void
}

/** Minimal settings sheet: engine override, cache budget, log access. */
export function SettingsSheet({ open, embedded = false, onClose, onSaved }: SettingsSheetProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState(false)
  const [query, setQuery] = useState('')
  const [section, setSection] = useState('general')
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  /**
   * Where this launch keeps its data.
   *
   * Read straight from the host rather than through platform(): this is a read-only value the
   * sheet alone shows, and adding it to the platform seam would mean touching the interface
   * every other page is typed against. A failure is silent — the row simply shows nothing,
   * which is better than a settings sheet that will not open because a folder could not be
   * described.
   */
  const [dataRoot, setDataRoot] = useState<DataRootInfo | null>(null)
  const [fontPacks, setFontPacks] = useState<FontPackInfo[]>([])
  const [fontBusy, setFontBusy] = useState<string | null>(null)
  const [fontError, setFontError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void platform().getSettings().then((value) => {
      if (!cancelled) setSettings(loadSettingsDraft(value))
    })
    // The last check is shown without asking the network again: opening settings should
    // not cost a request.
    void platform()
      .getUpdateStatus()
      .then((value) => {
        if (!cancelled) setUpdate(value)
      })
      .catch(() => undefined)
    void invoke<DataRootInfo>('get_data_root')
      .then((value) => {
        if (!cancelled) setDataRoot(value)
      })
      .catch(() => undefined)
    void platform()
      .listFontPacks()
      .then((packs) => {
        if (!cancelled) setFontPacks(packs)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    const refresh = (): void => {
      setDirty(settingsDraftIsDirty())
      setBusy(settingsDraftIsSaving())
    }
    refresh()
    return subscribeSettingsDraft(refresh)
  }, [])

  // Search is applied to the rendered rows so the values it shows are the draft's own
  // controls, not a second copy that could disagree with what will be saved.
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    body.dataset.search = query.trim().length > 0 ? 'true' : 'false'
    for (const row of Array.from(body.querySelectorAll<HTMLElement>('.sheet-row'))) {
      const values = Array.from(row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        'input, select, textarea'
      ))
        .map((field) => field.value)
        .join(' ')
      const text = ((row.textContent ?? '') + ' ' + values).toLowerCase()
      row.hidden = query.trim().length > 0 && !text.includes(query.trim().toLowerCase())
    }
  }, [query, section, settings])

  if (!open) return null

  // Clamped for display so the fields never show a number Rust would refuse.
  const fixed = clampFixedWindowSize(settings?.fixedWindowSize ?? DEFAULT_FIXED_WINDOW_SIZE)

  const patch = async (next: Partial<AppSettings>): Promise<void> => {
    const draft = updateSettingsDraft(next)
    if (draft) setSettings(draft)
    setDirty(settingsDraftIsDirty())
    setSaveError(null)
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    setSaveError(null)
    try {
      const saved = await saveSettingsDraft()
      setSettings(saved)
      setDirty(false)
      setSavedNotice(true)
      window.setTimeout(() => setSavedNotice(false), 3000)
      onSaved(saved)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const body = (
      <div
        className={embedded ? 'sheet sheet-embedded' : 'sheet'}
        data-testid="settings-sheet"
        onClick={(e) => e.stopPropagation()}
        role={embedded ? 'region' : 'dialog'}
        aria-label={zh.common.settings}
      >
        <header className="sheet-head">
          <h2>{zh.common.settings}</h2>
          <div className="sheet-head-actions">
            <input
              className="sheet-input sheet-search"
              data-testid="settings-search"
              type="search"
              placeholder="搜索设置项"
              aria-label="搜索设置项"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {!embedded ? (
              <button type="button" className="icon-btn" onClick={onClose} aria-label={zh.common.close}>
                <Close size={16} />
              </button>
            ) : null}
          </div>
        </header>
        {!embedded && dirty ? (
          <div className="sheet-unsaved" data-testid="settings-unsaved" role="status">
            有未保存的设置项
          </div>
        ) : !embedded && savedNotice ? (
          <div className="sheet-unsaved" data-testid="settings-saved" role="status">
            设置已保存
          </div>
        ) : null}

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

          <div className="sheet-body" data-section-active={section} ref={bodyRef}>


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
              <Fragment key={key}>
              <div className="sheet-row" data-section="reading">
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
              {/* The four playback rows above are the app-wide defaults; a file type
                  that has never chosen anything follows them. */}
              <div className="sheet-row sheet-row-compact" data-section="reading">
                <div>
                  <label htmlFor={'nav-position-' + key}>翻页按钮位置</label>
                </div>
                <div className="sheet-actions">
                  <select
                    id={'nav-position-' + key}
                    className="sheet-select"
                    data-testid={'nav-position-' + key}
                    value={binding?.navPosition ?? 'default'}
                    disabled={busy || !binding}
                    onChange={(e) => {
                      const value = e.target.value
                      setBinding({
                        navPosition: value === 'default' ? undefined : value === 'bottom' ? 'bottom' : 'side'
                      })
                    }}
                  >
                    <option value="default">跟随默认</option>
                    <option value="side">屏幕两侧</option>
                    <option value="bottom">底栏</option>
                  </select>
                </div>
              </div>
              <OverrideAutoHideRow
                id={'toolbar-auto-hide-' + key}
                label="底栏自动隐藏"
                value={binding?.toolbarAutoHide}
                fallback={settings?.toolbarAutoHide ?? DEFAULT_TOOLBAR_AUTO_HIDE}
                disabled={busy || !binding}
                onChange={(next) => setBinding({ toolbarAutoHide: next })}
              />
              {(() => {
                const sideValue = binding?.sideNavAutoHide
                const sideFallback = settings?.sideNavAutoHide ?? DEFAULT_SIDE_NAV_AUTO_HIDE
                const sideApplicable = (binding?.navPosition ?? settings?.navButtonPosition ?? DEFAULT_NAV_POSITION) !== 'bottom'
                return sideApplicable ? (
                  <OverrideAutoHideRow
                    id={'side-nav-auto-hide-' + key}
                    label="侧边翻页按钮自动隐藏"
                    value={sideValue}
                    fallback={sideFallback}
                    disabled={busy || !binding}
                    onChange={(next) => setBinding({ sideNavAutoHide: next })}
                  />
                ) : null
              })()}
              <div className="sheet-row sheet-row-compact" data-section="reading">
                <div>
                  <label htmlFor={'keep-toolbar-' + key}>写字时底栏常驻</label>
                </div>
                <div className="sheet-actions">
                  <select
                    id={'keep-toolbar-' + key}
                    className="sheet-select"
                    data-testid={'keep-toolbar-' + key}
                    value={binding?.keepToolbarInInkMode === undefined ? 'default' : binding.keepToolbarInInkMode ? 'yes' : 'no'}
                    disabled={busy || !binding}
                    onChange={(e) =>
                      setBinding({
                        keepToolbarInInkMode:
                          e.target.value === 'default' ? undefined : e.target.value === 'yes'
                      })
                    }
                  >
                    <option value="default">跟随默认</option>
                    <option value="yes">常驻</option>
                    <option value="no">跟随隐藏</option>
                  </select>
                </div>
              </div>
              </Fragment>
            )
          })}

          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="autostart">开机自启动</label>
              <p className="sheet-hint">
                登录 Windows 后在后台预加载，课堂上双击文件立即打开，不弹窗口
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

          {/* Its own switch: hiding on close and starting at login are different wishes,
              and one used to switch the other on. */}
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="close-to-tray">关闭窗口时最小化到托盘</label>
              <p className="sheet-hint">
                关闭按钮只把窗口收进托盘，需从托盘菜单「退出」才真正结束
              </p>
            </div>
            <input
              id="close-to-tray"
              type="checkbox"
              data-testid="close-to-tray"
              checked={settings?.closeToTray ?? true}
              disabled={busy || !settings}
              onChange={(e) => void patch({ closeToTray: e.target.checked })}
            />
          </div>

          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="close-tabs-on-minimize">最小化时同时关闭标签页</label>
              <p className="sheet-hint">关闭有未保存项的标签前会先询问；默认开启</p>
            </div>
            <input
              id="close-tabs-on-minimize"
              type="checkbox"
              data-testid="close-tabs-on-minimize"
              checked={settings?.closeTabsOnMinimize ?? true}
              disabled={busy || !settings}
              onChange={(e) => void patch({ closeTabsOnMinimize: e.target.checked })}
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
              <p className="sheet-hint">界面强调色；预设为中V角色常用色，可自定义</p>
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
              <label>外观默认值</label>
              <p className="sheet-hint">恢复主题色、透明度与字号，不影响窗口与历史</p>
            </div>
            <div className="sheet-actions">
            </div>
          </div>
          <div className="sheet-row" data-section="appearance">
            <div>
              <label htmlFor="toolbar-opacity">悬浮栏透明度</label>
              <p className="sheet-hint">
                {settings?.toolbarOpacity ?? 60}%，越低越透，投影仪上建议调高
              </p>
            </div>
            <div className="sheet-actions">
              <input
                id="toolbar-opacity"
                type="range"
                className="sheet-range"
                data-testid="toolbar-opacity"
                min={30}
                max={100}
                step={2}
                value={settings?.toolbarOpacity ?? 60}
                disabled={busy || !settings}
                onChange={(e) => void patch({ toolbarOpacity: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="appearance">
            <div>
              <label htmlFor="side-nav-opacity">侧栏透明度</label>
              <p className="sheet-hint">{settings?.sideNavOpacity ?? 60}%，翻页按钮所在侧栏</p>
            </div>
            <div className="sheet-actions">
              <input
                id="side-nav-opacity"
                type="range"
                className="sheet-range"
                data-testid="side-nav-opacity"
                min={30}
                max={100}
                step={2}
                value={settings?.sideNavOpacity ?? 60}
                disabled={busy || !settings}
                onChange={(e) => void patch({ sideNavOpacity: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="start-mode">开始放映按钮</label>
              <p className="sheet-hint">右下角默认提供哪些放映入口</p>
            </div>
            <div className="sheet-actions">
              <select
                id="start-mode"
                className="sheet-select"
                data-testid="start-mode"
                value={settings?.showStartMode ?? 'prefer-here'}
                disabled={busy || !settings}
                onChange={(e) =>
                  void patch({ showStartMode: e.target.value as ShowStartMode })
                }
              >
                <option value="prefer-here">优先从当前页</option>
                <option value="prefer-start">优先从头开始</option>
                <option value="here-only">仅当前页开始</option>
                <option value="start-only">仅从头开始</option>
              </select>
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="open-external">显示「使用 WPS 打开」</label>
              <p className="sheet-hint">在放映按钮左侧，用系统关联的程序打开本文件</p>
            </div>
            <div className="sheet-actions">
              <input
                id="open-external"
                type="checkbox"
                data-testid="open-external-toggle"
                checked={settings?.showOpenExternal ?? false}
                disabled={busy || !settings}
                onChange={(e) => void patch({ showOpenExternal: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="allow-move">放映时允许移动元素</label>
              <p className="sheet-hint">默认开启；每场放映也可用右键菜单临时切换</p>
            </div>
            <div className="sheet-actions">
              <input
                id="allow-move"
                type="checkbox"
                data-testid="allow-move"
                checked={settings?.allowElementMove ?? true}
                disabled={busy || !settings}
                onChange={(e) => void patch({ allowElementMove: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="allow-transform">放映时允许缩放和旋转</label>
              <p className="sheet-hint">默认关闭，只可移动元素；开启后显示八个缩放点与旋转点</p>
            </div>
            <div className="sheet-actions">
              <input
                id="allow-transform"
                type="checkbox"
                data-testid="allow-transform"
                checked={settings?.allowElementTransform ?? false}
                disabled={busy || !settings}
                onChange={(e) => void patch({ allowElementTransform: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="keep-move">结束放映后保留移动位置</label>
              <p className="sheet-hint">默认关闭；关闭则每场放映开始时元素回到上次保存的位置</p>
            </div>
            <div className="sheet-actions">
              <input
                id="keep-move"
                type="checkbox"
                data-testid="keep-move"
                checked={settings?.keepElementMove ?? false}
                disabled={busy || !settings}
                onChange={(e) => void patch({ keepElementMove: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="keep-scale">结束放映后保留缩放与旋转</label>
              <p className="sheet-hint">默认关闭；只保留缩放和旋转，移动位置由上一项单独决定</p>
            </div>
            <div className="sheet-actions">
              <input
                id="keep-scale"
                type="checkbox"
                data-testid="keep-scale"
                checked={settings?.keepElementScale ?? false}
                disabled={busy || !settings}
                onChange={(e) => void patch({ keepElementScale: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label>WPS 程序位置</label>
              <p className="sheet-hint">
                {settings?.wpsPath
                  ? settings.wpsPath
                  : '留空则自动探测；找不到时可手动指定 wpp.exe'}
              </p>
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn"
                data-testid="pick-wps"
                disabled={busy}
                onClick={() =>
                  void platform()
                    .pickWpsExecutable()
                    .then((picked) => {
                      if (picked) void patch({ wpsPath: picked })
                    })
                    .catch(() => undefined)
                }
              >
                选择程序
              </button>
              <button
                type="button"
                className="btn"
                data-testid="clear-wps"
                disabled={busy || !settings?.wpsPath}
                onClick={() => void patch({ wpsPath: '' })}
              >
                自动
              </button>
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="remember-window">记住窗口大小</label>
              <p className="sheet-hint">关闭后每次以默认大小打开</p>
            </div>
            <div className="sheet-actions">
              <input
                id="remember-window"
                type="checkbox"
                data-testid="remember-window"
                checked={settings?.rememberWindowSize ?? true}
                disabled={busy || !settings}
                onChange={(e) => void patch({ rememberWindowSize: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="general">
            <div>
              <label htmlFor="fixed-window">固定窗口大小</label>
              <p className="sheet-hint">
                {fixed.enabled
                  ? `启动与还原时固定为 ${fixed.width}×${fixed.height}`
                  : '开启后忽略记住的大小，每次以这里的尺寸打开'}
              </p>
            </div>
            <div className="sheet-actions">
              <input
                id="fixed-window"
                type="checkbox"
                data-testid="fixed-window"
                checked={fixed.enabled}
                disabled={busy || !settings}
                onChange={(e) =>
                  void patch({
                    fixedWindowSize: clampFixedWindowSize({ ...fixed, enabled: e.target.checked })
                  })
                }
              />
            </div>
          </div>
          {fixed.enabled ? (
            <FixedWindowRows
              value={fixed}
              disabled={busy || !settings}
              onChange={(next) => void patch({ fixedWindowSize: next })}
            />
          ) : null}
          <div className="sheet-row" data-section="general">
            <div>
              <label>窗口位置与大小</label>
              <p className="sheet-hint">还原到默认大小并居中，用于窗口被拖到奇怪位置时</p>
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn"
                data-testid="reset-window"
                disabled={busy}
                onClick={() => {
                  void platform().resetWindowLayout().catch(() => {
                    // Refused while fullscreen; the hint above says so.
                  })
                }}
              >
                还原窗口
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


          <div className="sheet-row" data-section="update">
            <div>
              <label>版本</label>
              <p className="sheet-hint" data-testid="update-current">
                {update?.current || '—'}
                {update?.available ? ' → ' + update.latest : ''}
              </p>
            </div>
            <div className="sheet-actions">
              <button
                type="button"
                className="btn"
                data-testid="check-update"
                disabled={busy || checkingUpdate}
                onClick={() => {
                  setCheckingUpdate(true)
                  void platform()
                    .checkForUpdates()
                    .then(setUpdate)
                    .finally(() => setCheckingUpdate(false))
                }}
              >
                {checkingUpdate ? '检查中…' : '检查更新'}
              </button>
              {update?.available ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="open-update"
                  onClick={() => void platform().openUpdatePage().catch(() => undefined)}
                >
                  前往下载
                </button>
              ) : null}
            </div>
          </div>
          {update && (update.error || update.notes) ? (
            <div className="sheet-row" data-section="update">
              <div style={{ minWidth: 0 }}>
                <p className="sheet-hint" data-testid="update-detail">
                  {update.error || update.notes}
                </p>
              </div>
            </div>
          ) : null}
          <div className="sheet-row" data-section="update">
            <div>
              <label htmlFor="update-auto">启动时检查更新</label>
              <p className="sheet-hint">只提示有新版本，不会自动替换程序</p>
            </div>
            <div className="sheet-actions">
              <input
                id="update-auto"
                type="checkbox"
                data-testid="update-auto"
                checked={settings?.updateAutoCheck ?? true}
                disabled={busy || !settings}
                onChange={(e) => void patch({ updateAutoCheck: e.target.checked })}
              />
            </div>
          </div>
          <div className="sheet-row" data-section="update">
            <div>
              <label htmlFor="update-mirror">更新镜像</label>
              <p className="sheet-hint">留空使用 GitHub；填写时只替换请求地址</p>
            </div>
            <div className="sheet-actions">
              <input
                id="update-mirror"
                className="sheet-input"
                data-testid="update-mirror"
                placeholder="https://api.github.com"
                value={settings?.updateMirror ?? ''}
                disabled={busy || !settings}
                onChange={(e) => void patch({ updateMirror: e.target.value })}
                onBlur={(e) => {
                  const trimmed = e.target.value.trim()
                  if (trimmed !== (settings?.updateMirror ?? '')) {
                    void patch({ updateMirror: trimmed })
                  }
                }}
              />
            </div>
          </div>

          <div className="sheet-row" data-section="engine">
            <div style={{ minWidth: 0 }}>
              <label>数据目录</label>
              <p className="sheet-hint" data-testid="data-root-mode">
                {dataRoot
                  ? dataRoot.mode === 'portable'
                    ? '便携版：数据随程序存放'
                    : '安装版：数据在用户目录'
                  : '—'}
              </p>
              <p className="sheet-hint" data-testid="data-root-path" style={{ wordBreak: 'break-all' }}>
                {dataRoot?.path || '—'}
              </p>
              {dataRoot?.created ? (
                <p className="sheet-hint" data-testid="data-root-notice">
                  首次运行：已创建数据目录
                </p>
              ) : null}
              {dataRoot?.error ? (
                <p className="sheet-hint" data-testid="data-root-error">
                  {dataRoot.error}
                </p>
              ) : null}
            </div>
          </div>
          <div className="sheet-row" data-section="engine">
            <div>
              <label>可选字体包</label>
              <p className="sheet-hint">只提供 OFL 许可的开源字体；下载后校验 SHA-256 并安装到用户字体目录</p>
              {fontError ? <p className="sheet-save-error">{fontError}</p> : null}
              <div className="font-pack-list">
                {fontPacks.map((pack) => (
                  <div className="font-pack-row" key={pack.id} data-testid={'font-pack-' + pack.id}>
                    <span>
                      <strong>{pack.name}</strong>
                      <span className="sheet-hint">
                        {' '}{pack.description} · {pack.license}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="btn"
                      disabled={fontBusy !== null || pack.installed}
                      data-testid={'font-install-' + pack.id}
                      onClick={() => {
                        setFontError(null)
                        setFontBusy(pack.id)
                        void platform()
                          .installFontPack(pack.id)
                          .then((installed) => {
                            setFontPacks((prev) =>
                              prev.map((item) =>
                                item.id === installed.id ? { ...item, installed: true, path: installed.path } : item
                              )
                            )
                          })
                          .catch((error) =>
                            setFontError(error instanceof Error ? error.message : String(error))
                          )
                          .finally(() => setFontBusy(null))
                      }}
                    >
                      {pack.installed ? '已安装' : fontBusy === pack.id ? '安装中…' : '下载并安装'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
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
        {embedded ? (
          <div className="sheet-save-dock">
            {dirty ? (
              <div className="sheet-save-hint" data-testid="settings-unsaved" role="status">
                有未保存的设置项
              </div>
            ) : savedNotice ? (
              <div className="sheet-save-hint sheet-save-hint-ok" data-testid="settings-saved" role="status">
                设置已保存
              </div>
            ) : null}
            {saveError ? (
              <span className="sheet-save-error sheet-save-hint" role="alert" data-testid="settings-save-error">
                {saveError}
              </span>
            ) : null}
            <button
              type="button"
              className="sheet-save-fab"
              data-testid="settings-save"
              aria-label="保存设置"
              title="保存设置"
              disabled={!dirty || busy}
              onClick={() => void save()}
            >
              {busy ? (
                <span className="sheet-save-fab-busy" aria-hidden="true">…</span>
              ) : (
                <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                  <path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          </div>
        ) : (
          <footer className="sheet-footer">
            {saveError ? (
              <span className="sheet-save-error" role="alert" data-testid="settings-save-error">
                {saveError}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-primary sheet-save"
              data-testid="settings-save"
              disabled={!dirty || busy}
              onClick={() => void save()}
            >
              {busy ? '正在保存…' : '保存'}
            </button>
          </footer>
        )}
      </div>
  )
  return embedded ? (
    <div className="settings-tab-page">{body}</div>
  ) : (
    <div className="sheet-backdrop" onClick={onClose} role="presentation">
      {body}
    </div>
  )
}
