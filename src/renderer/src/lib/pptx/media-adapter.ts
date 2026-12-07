/**
 * Host-side media presentation for a slide.
 *
 * The renderer library draws a media shape as a bare `<video controls>` or
 * `<audio controls>`. Two things about that are wrong for a classroom:
 *
 * - A video shows its own controls over a poster frame, and the poster is the only thing
 *   the audience is meant to see until the presenter starts it.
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

/**
 * Cover a video with a poster and a play mark.
 *
 * Native controls stay off until the presenter starts it: a control bar full of buttons
 * over a still frame is the thing PowerPoint does not do, and on a projector those
 * controls are unreadable anyway.
 */
function adaptVideo(video: HTMLVideoElement): void {
  if (video.hasAttribute(ADAPTED)) return
  video.setAttribute(ADAPTED, 'video')
  video.controls = false
  // preload="none" is the vendor's choice and is kept: a slide with four videos should not
  // pull four media files over the disk when it opens.

  const holder = video.parentElement
  if (!holder) return
  holder.style.position = holder.style.position || 'relative'

  const overlay = document.createElement('button')
  overlay.type = 'button'
  overlay.className = 'luocast-media-veil'
  overlay.setAttribute('aria-label', '播放视频')
  overlay.innerHTML = '<span class="luocast-media-play">' + PLAY_ICON + '</span>'
  overlay.style.cssText =
    'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;' +
    'border:0;padding:0;margin:0;cursor:pointer;color:#fff;background:rgba(12,16,22,0.22);' +
    'backdrop-filter:blur(0.5px);'

  const start = (): void => {
    overlay.remove()
    video.controls = true
    // A rejected play() is a codec or a policy problem, not a click failure. Putting the
    // veil back is the honest answer: the presenter can see the slide did not start.
    void video.play().catch(() => {
      video.controls = false
      if (!overlay.isConnected) holder.append(overlay)
    })
  }
  overlay.addEventListener('click', (event) => {
    event.stopPropagation()
    event.preventDefault()
    start()
  })
  // A poster-less video still needs the frame drawn before the veil goes away.
  holder.append(overlay)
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
    fallback.addEventListener('click', (event) => {
      event.stopPropagation()
      event.preventDefault()
      togglePanel()
    })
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

    toggle.addEventListener('click', (event) => {
      event.stopPropagation()
      if (audio.paused) void audio.play().catch(() => undefined)
      else audio.pause()
    })
    seek.addEventListener('input', (event) => {
      event.stopPropagation()
      const duration = audio.duration
      if (!Number.isFinite(duration) || duration <= 0) return
      audio.currentTime = (Number(seek.value) / 1000) * duration
    })
    seek.addEventListener('pointerdown', (event) => event.stopPropagation())
    mute.addEventListener('click', (event) => {
      event.stopPropagation()
      audio.muted = !audio.muted
      mute.style.opacity = audio.muted ? '0.5' : '1'
    })

    const sync = (): void => {
      const duration = audio.duration
      const position = audio.currentTime
      seek.value = String(
        Number.isFinite(duration) && duration > 0 ? Math.round((position / duration) * 1000) : 0
      )
      time.textContent = clock(position) + ' / ' + clock(duration)
      toggle.textContent = audio.paused ? '▶' : '❚❚'
    }
    audio.addEventListener('timeupdate', sync)
    audio.addEventListener('loadedmetadata', sync)
    audio.addEventListener('play', sync)
    audio.addEventListener('pause', sync)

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
    icon.addEventListener('click', (event) => {
      event.stopPropagation()
      event.preventDefault()
      togglePanel()
    })
  }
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

/** Pause every media element under a root, used when a slide goes away. */
export function pauseMedia(root: HTMLElement | null): void {
  if (!root) return
  for (const element of Array.from(root.querySelectorAll('video, audio'))) {
    const media = element as HTMLMediaElement
    try {
      media.pause()
    } catch {
      // Already detached.
    }
  }
}
