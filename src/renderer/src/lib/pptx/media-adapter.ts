/**
 * Host-side media presentation for a slide.
 *
 * The renderer library draws a media shape as a bare `<video controls>` or
 * `<audio controls>`. Two things about that are wrong for a classroom:
 *
 * - A video with a poster shows the library's own "Play" button over the poster and keeps
 *   the video element hidden. The host then added a second veil, so the audience saw two
 *   play buttons, and starting from the host veil left the library button and the poster
 *   in place.
 * - An audio shape gets a literal "Play" button, which replaces the icon the author drew.
 *   A deck that marks a listening exercise with a speaker icon ends up showing an English
 *   word instead.
 *
 * The adapter rewrites those two cases after the library renders, and leaves everything
 * else alone. It is deliberately idempotent: it runs on every animation step, and a
 * second pass must not stack a second overlay or a second panel.
 */

/** Marks an element whose media has already been adapted. */
const ADAPTED = 'data-luocast-media'
/** Marks the host's own start control. */
const ENTRY = 'data-luocast-media-entry'
/** The class the slide view and Playback use to recognise the host's veil. */
const VEIL_CLASS = 'luocast-media-veil'

/** A small inline triangle, so the play mark does not depend on a font. */
const PLAY_ICON =
  '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">' +
  '<path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>'

const SPEAKER_ICON =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">' +
  '<path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4z" fill="currentColor"/>' +
  '<path d="M15.5 9c1.2 1.1 1.2 4.9 0 6M18 7c2.2 2.2 2.2 7.8 0 10" ' +
  'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'

/** Format seconds as m:ss, for the audio panel. */
function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return minutes + ':' + String(rest).padStart(2, '0')
}

/** The vendor's stand-in button, which prints the English word "Play". */
function isVendorPlayButton(element: Element): boolean {
  const tag = element.tagName
  if (tag !== 'BUTTON') return false
  const text = (element.textContent ?? '').trim()
  return text === 'Play' || text.startsWith('Play ')
}

/** Remove every copy of the library's own Play button from a media shape. */
function removeVendorPlayButtons(holder: HTMLElement): void {
  for (const child of Array.from(holder.querySelectorAll('button'))) {
    if (isVendorPlayButton(child)) child.remove()
  }
}

/** The holder is the media shape itself. The library normally makes it absolute. */
function ensurePosition(holder: HTMLElement): void {
  const position = holder.style.position
  if (!position || position === 'static') holder.style.position = 'relative'
}

/**
 * The library draws a poster as a sibling image node inside the media shape.
 *
 * It is not the video's `poster` attribute: it is real DOM that stays above the video,
 * which is why the video has to be unhidden and the poster has to be hidden when the
 * first frame is actually available.
 */
function findPoster(holder: HTMLElement): { image: HTMLImageElement; container: HTMLElement | null } | null {
  const image = holder.querySelector('img')
  if (!image) return null
  const wrapper = image.closest<HTMLElement>('[data-rpv-node-id]')
  return { image, container: wrapper && wrapper !== holder ? wrapper : null }
}

type FrameCallbackVideo = {
  requestVideoFrameCallback?: (callback: () => void) => number
  cancelVideoFrameCallback?: (handle: number) => void
}

type VideoPhase = 'idle' | 'loading' | 'playing' | 'error'
type VeilMode = 'ready' | 'loading' | 'error'

interface VideoState {
  veil: HTMLButtonElement | null
  posterImage: HTMLImageElement | null
  posterContainer: HTMLElement | null
  phase: VideoPhase
  /** Increments on every start, failure and teardown, so a late promise cannot win. */
  token: number
  frameCleanup: (() => void) | null
  errorHandler: () => void
  start: () => void
}

const videoStates = new WeakMap<HTMLVideoElement, VideoState>()
/** Per-audio teardown, so a reused slide element never keeps old panels or listeners. */
const audioCleanups = new WeakMap<HTMLAudioElement, () => void>()

function setPosterHidden(state: VideoState, hidden: boolean): void {
  if (state.posterImage) state.posterImage.hidden = hidden
  if (state.posterContainer) state.posterContainer.hidden = hidden
}

/** Remove host veils, optionally keeping the one this state currently owns. */
function removeHostVeils(holder: HTMLElement, keep: HTMLButtonElement | null = null): void {
  for (const child of Array.from(holder.querySelectorAll('.' + VEIL_CLASS))) {
    if (child !== keep) child.remove()
  }
}

function setVeilContent(veil: HTMLButtonElement, mode: VeilMode): void {
  veil.dataset.state = mode
  veil.disabled = mode === 'loading'
  veil.setAttribute('aria-busy', mode === 'loading' ? 'true' : 'false')
  veil.style.cursor = mode === 'loading' ? 'default' : 'pointer'
  if (mode === 'ready') {
    veil.setAttribute('aria-label', '播放视频')
    veil.innerHTML = '<span class="luocast-media-play">' + PLAY_ICON + '</span>'
  } else if (mode === 'loading') {
    veil.setAttribute('aria-label', '正在载入视频')
    veil.innerHTML = '<span class="luocast-media-loading">正在载入…</span>'
  } else {
    veil.setAttribute('aria-label', '重试播放视频')
    veil.innerHTML = '<span class="luocast-media-retry">播放失败，点击重试</span>'
  }
}

function createVeil(state: VideoState): HTMLButtonElement {
  const veil = document.createElement('button')
  veil.type = 'button'
  veil.className = VEIL_CLASS
  veil.setAttribute(ENTRY, 'video')
  veil.style.cssText =
    'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;' +
    'border:0;padding:0;margin:0;cursor:pointer;color:#fff;background:rgba(12,16,22,0.22);' +
    'backdrop-filter:blur(0.5px);font-size:14px;font-family:inherit;z-index:3;'
  veil.addEventListener('click', (event) => {
    event.stopPropagation()
    event.preventDefault()
    state.start()
  })
  return veil
}

/**
 * Show (or update) the one host entry for a video.
 *
 * There is deliberately never a second start control: the vendor's poster button is
 * removed before this runs, and a stale veil is removed before a new one is appended.
 */
function showVeil(video: HTMLVideoElement, state: VideoState, mode: VeilMode): void {
  const holder = video.parentElement
  if (!holder) return
  ensurePosition(holder)
  let veil = state.veil
  if (!veil || !veil.isConnected || veil.parentElement !== holder) {
    removeHostVeils(holder)
    veil = createVeil(state)
    state.veil = veil
    holder.append(veil)
  } else {
    removeHostVeils(holder, veil)
  }
  setVeilContent(veil, mode)
}

function removeVeil(state: VideoState): void {
  state.veil?.remove()
  state.veil = null
}

/**
 * Wait until a frame can actually be shown, not merely until `play()` resolves.
 *
 * The promise resolves when playback is allowed to start, which can be before the first
 * frame is decoded and painted. Removing the veil there is what produced a black flash
 * (and, on a poster slide, a still poster over a playing video).
 */
function waitForFirstFrame(video: HTMLVideoElement, state: VideoState, onFrame: () => void): void {
  let settled = false
  const listeners: Array<[string, EventListener]> = []
  let frameCallbackId: number | null = null

  const cleanup = (): void => {
    for (const [type, handler] of listeners) video.removeEventListener(type, handler)
    listeners.length = 0
    if (frameCallbackId !== null) {
      const cancel = (video as unknown as FrameCallbackVideo).cancelVideoFrameCallback
      if (typeof cancel === 'function') {
        try {
          cancel.call(video, frameCallbackId)
        } catch {
          // The callback may already have fired.
        }
      }
      frameCallbackId = null
    }
    if (state.frameCleanup === cleanup) state.frameCleanup = null
  }

  const reveal = (): void => {
    if (settled) return
    settled = true
    cleanup()
    onFrame()
  }

  state.frameCleanup = cleanup

  const callbackVideo = video as unknown as FrameCallbackVideo
  let frameCallbackArmed = false
  if (typeof callbackVideo.requestVideoFrameCallback === 'function') {
    try {
      frameCallbackId = callbackVideo.requestVideoFrameCallback(() => {
        frameCallbackId = null
        reveal()
      })
      frameCallbackArmed = true
    } catch {
      frameCallbackId = null
    }
  }
  if (!frameCallbackArmed) {
    // No rVFC support (older engine): loadeddata/canplay/playing are the fallback.
    for (const type of ['loadeddata', 'canplay', 'playing']) {
      const handler = (): void => reveal()
      listeners.push([type, handler])
      video.addEventListener(type, handler)
    }
    // An autoplay video may already be presenting frames before the adapter ran.
    if (!video.paused && video.readyState >= 2) reveal()
  }
}

function failVideo(video: HTMLVideoElement, state: VideoState): void {
  if (state.phase === 'error') return
  state.token += 1
  state.phase = 'error'
  state.frameCleanup?.()
  state.frameCleanup = null
  video.controls = false
  setPosterHidden(state, false)
  try {
    video.pause()
  } catch {
    // Already detached.
  }
  showVeil(video, state, 'error')
}

function startVideo(video: HTMLVideoElement, state: VideoState, showLoading: boolean): void {
  if (state.phase === 'loading' || state.phase === 'playing') return
  state.token += 1
  const token = state.token
  state.phase = 'loading'
  setPosterHidden(state, false)
  if (showLoading) showVeil(video, state, 'loading')

  const onFrame = (): void => {
    if (state.token !== token || state.phase !== 'loading') return
    state.phase = 'playing'
    state.frameCleanup?.()
    state.frameCleanup = null
    removeVeil(state)
    setPosterHidden(state, true)
    video.controls = true
  }

  waitForFirstFrame(video, state, onFrame)

  let promise: Promise<void> | undefined
  try {
    promise = video.play()
  } catch {
    if (state.token === token && state.phase === 'loading') failVideo(video, state)
    return
  }
  if (promise && typeof promise.catch === 'function') {
    promise.catch(() => {
      if (state.token === token && state.phase === 'loading') failVideo(video, state)
    })
  }
}

/**
 * Unify the library's poster Play button and the host veil into one entry.
 *
 * With a poster the library hides the video element and draws its own button. The video
 * is made visible underneath the poster (so the first frame has somewhere to appear),
 * the library button is removed, and the host veil is the only start control.
 */
function adaptVideo(video: HTMLVideoElement): void {
  if (video.hasAttribute(ADAPTED)) {
    const holder = video.parentElement
    if (holder) removeVendorPlayButtons(holder)
    return
  }
  const holder = video.parentElement
  if (!holder) return
  video.setAttribute(ADAPTED, 'video')
  video.controls = false
  removeVendorPlayButtons(holder)
  ensurePosition(holder)

  const poster = findPoster(holder)
  if (poster) {
    poster.image.hidden = false
    if (poster.container) poster.container.hidden = false
  }
  // The library sets `hidden` on a video with a poster. Keeping that would leave the host
  // veil covering an invisible video, so the first frame could never appear.
  video.hidden = false

  const state: VideoState = {
    veil: null,
    posterImage: poster?.image ?? null,
    posterContainer: poster?.container ?? null,
    phase: 'idle',
    token: 0,
    frameCleanup: null,
    errorHandler: () => undefined,
    start: () => undefined
  }
  state.start = () => startVideo(video, state, true)
  state.errorHandler = () => {
    if (video.isConnected) failVideo(video, state)
  }
  video.addEventListener('error', state.errorHandler)
  videoStates.set(video, state)

  // `autoplay` is the author's decision. Start without a click and without a start
  // button; if the browser blocks it, the failure path below leaves a retry entry.
  const autoplay = video.autoplay || video.dataset.autoplay === 'true'
  if (autoplay) {
    startVideo(video, state, false)
  } else if (video.error) {
    showVeil(video, state, 'error')
  } else {
    showVeil(video, state, 'ready')
  }
}

/**
 * Turn an audio shape into the icon the author drew, plus a small local panel.
 *
 * The panel is a sibling of the media element inside the same shape, so it travels with
 * the shape and is clipped by the slide like any other content.
 */
function adaptAudio(audio: HTMLAudioElement, node: HTMLElement): void {
  if (audio.hasAttribute(ADAPTED)) return
  audio.setAttribute(ADAPTED, 'audio')
  audio.controls = false
  const controller = new AbortController()

  // The vendor hides the element behind a "Play" button when a poster exists. Both go:
  // the poster image stays visible, and it becomes the control.
  for (const child of Array.from(node.querySelectorAll('button'))) {
    if (isVendorPlayButton(child)) child.remove()
  }
  audio.style.position = 'absolute'
  audio.style.width = '1px'
  audio.style.height = '1px'
  audio.style.opacity = '0'
  audio.style.pointerEvents = 'none'
  audio.hidden = false

  const icon = node.querySelector('img')
  if (icon) {
    icon.style.cursor = 'pointer'
    icon.style.pointerEvents = 'auto'
  } else if (!node.querySelector('.luocast-audio-icon')) {
    // No authored icon: draw one so the shape is still obviously a sound.
    const fallback = document.createElement('button')
    fallback.type = 'button'
    fallback.className = 'luocast-audio-icon'
    fallback.setAttribute('aria-label', '播放音频')
    fallback.innerHTML = SPEAKER_ICON
    fallback.style.cssText =
      'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;' +
      'color:#1f2937;background:rgba(255,255,255,0.9);border:1px solid #d4d8de;' +
      'border-radius:6px;cursor:pointer;padding:0;'
    fallback.addEventListener(
      'click',
      (event) => {
        event.stopPropagation()
        event.preventDefault()
        togglePanel()
      },
      { signal: controller.signal }
    )
    node.append(fallback)
  }

  let panel: HTMLDivElement | null = null
  const ensurePanel = (): HTMLDivElement => {
    if (panel) return panel
    panel = document.createElement('div')
    panel.className = 'luocast-audio-panel'
    panel.style.cssText =
      'position:absolute;left:0;top:100%;margin-top:4px;z-index:5;display:flex;' +
      'align-items:center;gap:8px;padding:6px 8px;border-radius:8px;' +
      'background:rgba(18,22,30,0.88);color:#e5e7eb;font-size:12px;' +
      'font-family:inherit;white-space:nowrap;box-shadow:0 8px 20px rgba(0,0,0,0.35);'

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.setAttribute('aria-label', '播放/暂停')
    toggle.textContent = '▶'
    toggle.style.cssText =
      'border:0;background:transparent;color:#fff;font-size:13px;cursor:pointer;padding:0 2px;'

    const seek = document.createElement('input')
    seek.type = 'range'
    seek.min = '0'
    seek.max = '1000'
    seek.value = '0'
    seek.setAttribute('aria-label', '播放进度')
    seek.style.cssText = 'width:110px;accent-color:#66ccff;'

    const time = document.createElement('span')
    time.textContent = '0:00'

    const mute = document.createElement('button')
    mute.type = 'button'
    mute.setAttribute('aria-label', '静音')
    mute.textContent = '♪'
    mute.style.cssText =
      'border:0;background:transparent;color:#fff;font-size:13px;cursor:pointer;padding:0 2px;'

    toggle.addEventListener(
      'click',
      (event) => {
        event.stopPropagation()
        if (audio.paused) void audio.play().catch(() => undefined)
        else audio.pause()
      },
      { signal: controller.signal }
    )
    seek.addEventListener(
      'input',
      (event) => {
        event.stopPropagation()
        const duration = audio.duration
        if (!Number.isFinite(duration) || duration <= 0) return
        audio.currentTime = (Number(seek.value) / 1000) * duration
      },
      { signal: controller.signal }
    )
    seek.addEventListener('pointerdown', (event) => event.stopPropagation(), {
      signal: controller.signal
    })
    mute.addEventListener(
      'click',
      (event) => {
        event.stopPropagation()
        audio.muted = !audio.muted
        mute.style.opacity = audio.muted ? '0.5' : '1'
      },
      { signal: controller.signal }
    )

    const sync = (): void => {
      const duration = audio.duration
      const position = audio.currentTime
      seek.value = String(
        Number.isFinite(duration) && duration > 0 ? Math.round((position / duration) * 1000) : 0
      )
      time.textContent = clock(position) + ' / ' + clock(duration)
      toggle.textContent = audio.paused ? '▶' : '❚❚'
    }
    audio.addEventListener('timeupdate', sync, { signal: controller.signal })
    audio.addEventListener('loadedmetadata', sync, { signal: controller.signal })
    audio.addEventListener('play', sync, { signal: controller.signal })
    audio.addEventListener('pause', sync, { signal: controller.signal })

    panel.append(toggle, seek, time, mute)
    node.append(panel)
    return panel
  }

  const togglePanel = (): void => {
    const next = ensurePanel()
    next.style.display = next.style.display === 'none' ? 'flex' : 'none'
    if (next.style.display === 'none') audio.pause()
  }

  if (icon) {
    icon.addEventListener(
      'click',
      (event) => {
        event.stopPropagation()
        event.preventDefault()
        togglePanel()
      },
      { signal: controller.signal }
    )
  }

  audioCleanups.set(audio, () => {
    controller.abort()
    panel?.remove()
    node.querySelector('.luocast-audio-icon')?.remove()
    audio.removeAttribute(ADAPTED)
  })
}

/**
 * Adapt every media shape on a rendered slide.
 *
 * Called after each render, so it must tolerate being run repeatedly and must never throw:
 * a slide that cannot be adapted should look like the library drew it, not vanish.
 */
export function adaptMedia(root: HTMLElement): void {
  try {
    for (const video of Array.from(root.querySelectorAll('video'))) {
      adaptVideo(video)
    }
    for (const audio of Array.from(root.querySelectorAll('audio'))) {
      const node = audio.closest<HTMLElement>('[data-rpv-node-id]')
      if (node) adaptAudio(audio, node)
    }
  } catch {
    // A shape the adapter does not understand keeps the library's own rendering.
  }
}

/**
 * Pause every media element under a root, used when a slide goes away.
 *
 * The slide element is reused for the next page, so the host state has to go with it:
 * the veil and its listeners are removed, the library's poster is restored, and a later
 * `adaptMedia` starts the next page from a clean video element.
 */
export function pauseMedia(root: HTMLElement | null): void {
  if (!root) return
  for (const element of Array.from(root.querySelectorAll('video, audio'))) {
    const media = element as HTMLMediaElement
    try {
      media.pause()
    } catch {
      // Already detached.
    }
    if (element.tagName !== 'VIDEO') {
      const audio = element as HTMLAudioElement
      const cleanup = audioCleanups.get(audio)
      if (cleanup) {
        cleanup()
        audioCleanups.delete(audio)
      } else if (audio.hasAttribute(ADAPTED)) {
        audio.removeAttribute(ADAPTED)
      }
      audio.controls = false
      continue
    }
    const video = element as HTMLVideoElement
    const state = videoStates.get(video)
    if (!state) {
      if (video.hasAttribute(ADAPTED)) video.removeAttribute(ADAPTED)
      continue
    }
    state.token += 1
    state.phase = 'idle'
    state.frameCleanup?.()
    state.frameCleanup = null
    video.removeEventListener('error', state.errorHandler)
    removeVeil(state)
    const holder = video.parentElement
    if (holder) removeHostVeils(holder)
    video.controls = false
    if (state.posterImage) {
      setPosterHidden(state, false)
      video.hidden = true
    } else {
      video.hidden = false
    }
    video.removeAttribute(ADAPTED)
    videoStates.delete(video)
  }
}
