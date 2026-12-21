// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { adaptMedia, pauseMedia } from '../../src/renderer/src/lib/pptx/media-adapter'

/**
 * The library's media shape as react-pptx 0.6.5 draws it:
 * - a poster shape (an image node) as a sibling of the media element,
 * - the video hidden behind that poster,
 * - a literal "Play" button when a poster exists (none without one).
 *
 * The adapter has to leave exactly one way to start the video, keep the video visible
 * underneath the poster, and only uncover it once a frame is ready.
 */

interface Fixture {
  root: HTMLDivElement
  holder: HTMLDivElement
  video: HTMLVideoElement
  posterImage: HTMLImageElement | null
  posterContainer: HTMLDivElement | null
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
}

function mediaShape(options: { poster?: boolean; autoplay?: boolean } = {}): Fixture {
  const root = document.createElement('div')
  const holder = document.createElement('div')
  holder.dataset.rpvNodeId = '7'
  holder.style.position = 'absolute'

  let posterImage: HTMLImageElement | null = null
  let posterContainer: HTMLDivElement | null = null
  if (options.poster) {
    posterContainer = document.createElement('div')
    posterContainer.dataset.rpvNodeId = '8'
    posterImage = document.createElement('img')
    posterContainer.append(posterImage)
    holder.append(posterContainer)
  }

  const video = document.createElement('video')
  video.hidden = Boolean(options.poster)
  video.controls = true
  video.preload = 'none'
  if (options.autoplay) video.autoplay = true
  const play = vi.fn(() => Promise.resolve())
  const pause = vi.fn()
  Object.defineProperty(video, 'play', { value: play, configurable: true })
  Object.defineProperty(video, 'pause', { value: pause, configurable: true })
  holder.append(video)

  if (options.poster) {
    const vendor = document.createElement('button')
    vendor.type = 'button'
    vendor.textContent = 'Play'
    vendor.setAttribute('aria-label', 'Play video')
    holder.append(vendor)
  }

  root.append(holder)
  document.body.append(root)
  return { root, holder, video, posterImage, posterContainer, play, pause }
}

function veils(holder: HTMLElement): HTMLButtonElement[] {
  return Array.from(holder.querySelectorAll<HTMLButtonElement>('.' + 'luocast-media-veil'))
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('media adapter: one video entry, real first frame', () => {
  it('removes the vendor poster Play and leaves one host veil with the video visible', () => {
    const fixture = mediaShape({ poster: true })
    adaptMedia(fixture.root)

    expect(fixture.holder.querySelectorAll('button')).toHaveLength(1)
    expect(veils(fixture.holder)).toHaveLength(1)
    expect(veils(fixture.holder)[0].getAttribute('data-state')).toBe('ready')
    // The library hides the video behind the poster; the host has to unhide it so the
    // first frame can be painted once the veil is gone.
    expect(fixture.video.hidden).toBe(false)
    expect(fixture.video.controls).toBe(false)
    expect(fixture.posterImage!.hidden).toBe(false)
  })

  it('shows exactly one host button when the vendor drew no poster', () => {
    const fixture = mediaShape({ poster: false })
    adaptMedia(fixture.root)

    expect(fixture.holder.querySelectorAll('button')).toHaveLength(1)
    expect(veils(fixture.holder)[0].getAttribute('aria-label')).toBe('播放视频')
    expect(fixture.video.hidden).toBe(false)
    expect(fixture.video.controls).toBe(false)
  })

  it('does not treat a resolved play() promise as the first frame', async () => {
    const fixture = mediaShape({ poster: true })
    adaptMedia(fixture.root)
    veils(fixture.holder)[0].click()

    expect(fixture.play).toHaveBeenCalledTimes(1)
    expect(veils(fixture.holder)).toHaveLength(1)
    expect(veils(fixture.holder)[0].getAttribute('data-state')).toBe('loading')

    await Promise.resolve()
    // play() has resolved, but no frame has been presented yet: the veil stays.
    expect(veils(fixture.holder)).toHaveLength(1)
    expect(fixture.video.controls).toBe(false)
    expect(fixture.posterImage!.hidden).toBe(false)

    fixture.video.dispatchEvent(new Event('loadeddata'))
    expect(veils(fixture.holder)).toHaveLength(0)
    expect(fixture.video.controls).toBe(true)
    expect(fixture.posterImage!.hidden).toBe(true)
    expect(fixture.posterContainer!.hidden).toBe(true)
  })

  it('reveals on canplay and playing as well', () => {
    const fixture = mediaShape({ poster: false })
    adaptMedia(fixture.root)
    veils(fixture.holder)[0].click()
    fixture.video.dispatchEvent(new Event('canplay'))
    expect(veils(fixture.holder)).toHaveLength(0)
    expect(fixture.video.controls).toBe(true)

    const second = mediaShape({ poster: false })
    adaptMedia(second.root)
    veils(second.holder)[0].click()
    second.video.dispatchEvent(new Event('playing'))
    expect(veils(second.holder)).toHaveLength(0)
  })

  it('reveals when requestVideoFrameCallback reports a presented frame', () => {
    const fixture = mediaShape({ poster: true })
    let frame: (() => void) | null = null
    Object.defineProperty(fixture.video, 'requestVideoFrameCallback', {
      configurable: true,
      value: vi.fn((callback: () => void) => {
        frame = callback
        return 1
      })
    })
    Object.defineProperty(fixture.video, 'cancelVideoFrameCallback', {
      configurable: true,
      value: vi.fn()
    })

    adaptMedia(fixture.root)
    veils(fixture.holder)[0].click()
    expect(frame).not.toBeNull()
    expect(veils(fixture.holder)).toHaveLength(1)
    frame!()
    expect(veils(fixture.holder)).toHaveLength(0)
    expect(fixture.video.controls).toBe(true)
  })

  it('leaves a retry button when playback is rejected or errors', async () => {
    const fixture = mediaShape({ poster: true })
    fixture.play.mockImplementationOnce(() => Promise.reject(new Error('blocked')))
    adaptMedia(fixture.root)
    veils(fixture.holder)[0].click()
    await Promise.resolve()

    const retry = veils(fixture.holder)[0]
    expect(veils(fixture.holder)).toHaveLength(1)
    expect(retry.getAttribute('data-state')).toBe('error')
    expect(retry.getAttribute('aria-label')).toContain('重试')
    expect(retry.textContent).toContain('重试')
    expect(fixture.video.controls).toBe(false)
    expect(fixture.play).toHaveBeenCalledTimes(1)

    retry.click()
    expect(fixture.play).toHaveBeenCalledTimes(2)
    expect(veils(fixture.holder)[0].getAttribute('data-state')).toBe('loading')
    fixture.video.dispatchEvent(new Event('playing'))
    expect(veils(fixture.holder)).toHaveLength(0)
    expect(fixture.video.controls).toBe(true)
  })

  it('turns a media error event into a retry entry', () => {
    const fixture = mediaShape({ poster: true })
    adaptMedia(fixture.root)
    veils(fixture.holder)[0].click()
    fixture.video.dispatchEvent(new Event('error'))

    expect(veils(fixture.holder)).toHaveLength(1)
    expect(veils(fixture.holder)[0].getAttribute('data-state')).toBe('error')
    expect(fixture.video.controls).toBe(false)
    expect(fixture.posterImage!.hidden).toBe(false)
  })

  it('starts an autoplay video without adding a click entry; failure stays retryable', async () => {
    const fixture = mediaShape({ poster: true, autoplay: true })
    adaptMedia(fixture.root)
    expect(fixture.play).toHaveBeenCalledTimes(1)
    expect(fixture.holder.querySelectorAll('button')).toHaveLength(0)
    expect(fixture.video.hidden).toBe(false)

    fixture.video.dispatchEvent(new Event('loadeddata'))
    expect(fixture.posterImage!.hidden).toBe(true)
    expect(fixture.video.controls).toBe(true)

    const blocked = mediaShape({ poster: true, autoplay: true })
    blocked.play.mockImplementationOnce(() => Promise.reject(new Error('not allowed')))
    adaptMedia(blocked.root)
    await Promise.resolve()
    expect(veils(blocked.holder)).toHaveLength(1)
    expect(veils(blocked.holder)[0].getAttribute('data-state')).toBe('error')
  })

  it('is idempotent across animation steps', () => {
    const fixture = mediaShape({ poster: true })
    adaptMedia(fixture.root)
    adaptMedia(fixture.root)
    expect(fixture.holder.querySelectorAll('button')).toHaveLength(1)
    expect(veils(fixture.holder)).toHaveLength(1)
  })

  it('pauseMedia pauses, strips the host entry, and restores the poster for the next page', () => {
    const fixture = mediaShape({ poster: true })
    adaptMedia(fixture.root)
    veils(fixture.holder)[0].click()
    fixture.video.dispatchEvent(new Event('playing'))
    expect(fixture.video.controls).toBe(true)
    expect(fixture.posterImage!.hidden).toBe(true)

    pauseMedia(fixture.root)
    expect(fixture.pause).toHaveBeenCalledTimes(1)
    expect(veils(fixture.holder)).toHaveLength(0)
    expect(fixture.video.controls).toBe(false)
    expect(fixture.video.hidden).toBe(true)
    expect(fixture.posterImage!.hidden).toBe(false)
    expect(fixture.video.hasAttribute('data-luocast-media')).toBe(false)

    // The same slide element is reused: adapting again must arm one fresh entry.
    adaptMedia(fixture.root)
    expect(veils(fixture.holder)).toHaveLength(1)
    expect(fixture.video.hidden).toBe(false)
  })

  it('never throws and pauses audio shapes on a page switch', () => {
    const root = document.createElement('div')
    const node = document.createElement('div')
    node.dataset.rpvNodeId = '9'
    const audio = document.createElement('audio')
    const icon = document.createElement('img')
    const vendor = document.createElement('button')
    vendor.textContent = 'Play'
    const pause = vi.fn()
    Object.defineProperty(audio, 'pause', { value: pause, configurable: true })
    node.append(icon, audio, vendor)
    root.append(node)
    document.body.append(root)

    adaptMedia(root)
    expect(node.querySelectorAll('button')).toHaveLength(0)
    expect(audio.hasAttribute('data-luocast-media')).toBe(true)
    pauseMedia(root)
    expect(pause).toHaveBeenCalledTimes(1)
  })
})