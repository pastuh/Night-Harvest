import { useEffect, useMemo, useRef, useState } from 'react'
import { civitaiVideoToStillFrameUrl, isCivitaiVideoPreviewUrl } from '../../../shared/utils'
import { useT } from '../i18n/context'
import { useOffscreenPause } from '../hooks/useOffscreenPause'
import { mapPreviewSrcs, toVideoPlaySrc } from '../utils/preview-src'
import { selectPreviewSource } from '../utils/preview-display'
import { toCachedPreviewSrc } from '../../../shared/preview-cache-url'
import {
  withDefaultPreviewDomain,
  type ModelCardPreviewSource,
  type VideoPreviewAvailability
} from '../utils/model-card-preview'

interface Props {
  urls: string[]
  className?: string
  /** Virtual grids should use eager — lazy often delays thumbs until after scroll settles. */
  loading?: 'lazy' | 'eager'
  /** Start the image when its grid admits it, then keep it mounted across scrolling. */
  load?: boolean
  /** Optional Civitai video URL — hover playback when videoPreviews is enabled. */
  videoUrl?: string
  videoPreviews?: boolean
  /** Whether this version has a video preview (from cache / prefetch). */
  videoAvailability?: VideoPreviewAvailability
  /** Resolve video on hover when URL is not cached yet (Library / Early access). */
  videoFetch?: ModelCardPreviewSource
  /** Fired when the currently shown candidate fails to load (after internal fallback). */
  onError?: () => void
  /** Fired when every image candidate failed (including video poster). */
  onAllFailed?: () => void
  /** Parent has exhausted API/gallery retries; stop the loading animation. */
  unavailable?: boolean
}

type VideoLoadPhase =
  | 'idle'
  | 'fetching-url'
  | 'loading-media'
  | 'playing'
  | 'failed'

const HOVER_DEBOUNCE_MS = 1000
const VIDEO_LOAD_TIMEOUT_MS = 15_000
const VIDEO_CHECK_TIMEOUT_MS = 12_000

function videoUrlFromResolveResult(
  resolved: { videoPreviewUrl?: string; videoPreviewUrls?: string[] } | undefined
): string | undefined {
  return resolved?.videoPreviewUrl ?? resolved?.videoPreviewUrls?.[0]
}

export function PreviewThumb({
  urls,
  className = 'gallery-thumb',
  loading = 'lazy',
  load = true,
  videoUrl,
  videoPreviews = false,
  videoAvailability = 'unknown',
  videoFetch,
  onError,
  onAllFailed,
  unavailable = false
}: Props) {
  const t = useT()
  const pauseOffscreen = useOffscreenPause()
  const candidates = useMemo(() => {
    const mapped = mapPreviewSrcs(urls.filter(Boolean))
    if (mapped.length) return mapped
    const rawVideo = videoUrl?.trim()
    if (!rawVideo) return mapped
    const still =
      (isCivitaiVideoPreviewUrl(rawVideo) ? civitaiVideoToStillFrameUrl(rawVideo) : undefined) ??
      rawVideo
    return mapPreviewSrcs(still ? [still] : [])
  }, [urls.join('|'), videoUrl])
  const [activeSrc, setActiveSrc] = useState(() => candidates[0] ?? '')
  const [hasRequested, setHasRequested] = useState(load)
  const previousCandidatesRef = useRef(candidates)
  const [failed, setFailed] = useState(false)
  const [imageLoaded, setImageLoaded] = useState(false)
  // Keep the last decoded image mounted while a new cover/cache URL loads.
  const [paintedSrc, setPaintedSrc] = useState('')
  const [shimmerVisible, setShimmerVisible] = useState(true)
  /** Local/cache URLs died — keep remote shimmer while parent refetches from API. */
  const [awaitingRemote, setAwaitingRemote] = useState(false)
  /**
   * A remote URL is not proof of a disk-cache hit; only local paths use the cache shimmer.
   * After an API wait, keep the wide (remote) shimmer until the image paints —
   * switching to the narrow cache shimmer first causes a visible "wave".
   */
  const [remoteShimmerUntilPaint, setRemoteShimmerUntilPaint] = useState(
    () => !candidates.length || /^https?:\/\//i.test(candidates[0])
  )
  const [pointerInside, setPointerInside] = useState(false)
  const imgRef = useRef<HTMLImageElement>(null)
  const currentSourceRef = useRef(activeSrc)
  currentSourceRef.current = activeSrc
  const hadNoCandidatesRef = useRef(candidates.length === 0)
  const [hoverActive, setHoverActive] = useState(false)
  const [showVideoLayer, setShowVideoLayer] = useState(false)
  const [resolvedVideoUrl, setResolvedVideoUrl] = useState<string | undefined>()
  const [playableVideoSrc, setPlayableVideoSrc] = useState('')
  const [videoPhase, setVideoPhase] = useState<VideoLoadPhase>('idle')
  const [hoverConfirmedAbsent, setHoverConfirmedAbsent] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const fetchStartedRef = useRef(false)
  const playKeyRef = useRef('')
  const hoverGenerationRef = useRef(0)

  const effectiveVideoUrl = (videoUrl ?? resolvedVideoUrl)?.trim()
  const availability: VideoPreviewAvailability = effectiveVideoUrl
    ? 'available'
    : hoverConfirmedAbsent || videoAvailability === 'absent'
      ? 'absent'
      : videoAvailability

  const markVideoAbsent = (src: ModelCardPreviewSource) => {
    setHoverConfirmedAbsent(true)
    setVideoPhase('failed')
    if (src.modelId > 0 && src.versionId > 0) {
      void window.api.markVersionVideoAbsent(src.versionId, src.modelId)
    }
  }

  useEffect(() => {
    if (load) setHasRequested(true)
  }, [load])

  /** The sources that failed for one list (key = the list); another list starts empty, lazily in onError. */
  const failedSrcsRef = useRef<{ key: string; failed: Set<string> }>({ key: '', failed: new Set() })

  useEffect(() => {
    const previous = previousCandidatesRef.current
    previousCandidatesRef.current = candidates
    setActiveSrc((current) => selectPreviewSource(current, previous, candidates))
    setFailed(false)
    setAwaitingRemote(false)
  }, [candidates.join('|')])

  useEffect(() => {
    const len = candidates.length
    const cameFromEmpty = hadNoCandidatesRef.current
    hadNoCandidatesRef.current = len === 0

    setFailed(false)
    setAwaitingRemote(false)
    setImageLoaded(false)
    setShimmerVisible(true)
    // Empty → API wait, or first URLs after empty: keep wide shimmer until paint.
    setRemoteShimmerUntilPaint(len === 0 || cameFromEmpty || /^https?:\/\//i.test(activeSrc))
  }, [activeSrc])

  useEffect(() => {
    setShowVideoLayer(false)
    setResolvedVideoUrl(undefined)
    setPlayableVideoSrc('')
    setVideoPhase('idle')
    setHoverConfirmedAbsent(false)
    fetchStartedRef.current = false
    playKeyRef.current = ''
  }, [activeSrc, videoUrl, videoAvailability])

  const onAllFailedRef = useRef(onAllFailed)
  onAllFailedRef.current = onAllFailed

  // Reveal each loaded image immediately. decode() can stay pending for lazy
  // images in content-visibility grids, even with complete=true/naturalWidth>0.
  // Waiting for it hid valid disk-cache hits and made covers appear in groups.
  const revealLoadedImage = (el: HTMLImageElement | null, source = activeSrc) => {
    if (!el || !el.complete || el.naturalWidth <= 0) return
    if (imgRef.current !== el || currentSourceRef.current !== source) return
    setPaintedSrc(source)
    setImageLoaded(true)
    setRemoteShimmerUntilPaint(false)
  }

  useEffect(() => {
    if (imageLoaded || !activeSrc) return
    revealLoadedImage(imgRef.current)
  }, [activeSrc, imageLoaded])

  useEffect(() => {
    if (!imageLoaded || !shimmerVisible) return
    const timer = window.setTimeout(() => setShimmerVisible(false), 320)
    return () => window.clearTimeout(timer)
  }, [imageLoaded, shimmerVisible])

  useEffect(() => {
    if (!pointerInside || !videoPreviews) {
      setHoverActive(false)
      return
    }
    const timer = window.setTimeout(() => setHoverActive(true), HOVER_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [pointerInside, videoPreviews])

  useEffect(() => {
    if (hoverActive) return
    hoverGenerationRef.current += 1
    setShowVideoLayer(false)
    setPlayableVideoSrc('')
    playKeyRef.current = ''
    fetchStartedRef.current = false
    videoRef.current?.pause()
    if (videoRef.current) videoRef.current.currentTime = 0
    setVideoPhase('idle')
  }, [hoverActive])

  useEffect(() => {
    if (
      !hoverActive ||
      !videoPreviews ||
      effectiveVideoUrl ||
      !videoFetch ||
      hoverConfirmedAbsent ||
      videoAvailability === 'absent'
    ) {
      return
    }
    if (fetchStartedRef.current) return
    fetchStartedRef.current = true
    setVideoPhase('fetching-url')
    const generation = hoverGenerationRef.current
    const src = withDefaultPreviewDomain(videoFetch)
    const request = {
      modelId: src.modelId,
      versionId: src.versionId,
      sourceDomain: src.sourceDomain,
      nsfw: src.nsfw ?? true,
      nsfwLevel: src.nsfwLevel,
      strictVersion: true,
      interactive: true
    }

    void (async () => {
      try {
        const [resolved] = await window.api.resolvePreviewBatch([request], 'all')
        if (generation !== hoverGenerationRef.current) return

        let url = videoUrlFromResolveResult(resolved)?.trim()
        if (!url) {
          const [videoRow] = await window.api.resolveVideoPreviewBatch([request], 'all')
          if (generation !== hoverGenerationRef.current) return
          url = videoUrlFromResolveResult(videoRow)?.trim()
        }

        if (url) {
          setResolvedVideoUrl(url)
        } else {
          markVideoAbsent(src)
        }
      } catch {
        if (generation !== hoverGenerationRef.current) return
        markVideoAbsent(src)
      }
    })()
  }, [hoverActive, videoPreviews, effectiveVideoUrl, videoFetch, hoverConfirmedAbsent, videoAvailability])

  useEffect(() => {
    if (!hoverActive || !videoPreviews || !effectiveVideoUrl) return
    if (playKeyRef.current === effectiveVideoUrl) return

    playKeyRef.current = effectiveVideoUrl
    setShowVideoLayer(false)
    // The video is never stored on disk; <video> plays the remote Civitai URL itself.
    // Only a Civitai media host; any other remote URL gets no video.
    const playSrc = toVideoPlaySrc(effectiveVideoUrl)
    setPlayableVideoSrc(playSrc)
    setVideoPhase(playSrc ? 'loading-media' : 'failed')
  }, [hoverActive, videoPreviews, effectiveVideoUrl])

  useEffect(() => {
    if (!hoverActive || videoPhase !== 'fetching-url') return
    const timer = window.setTimeout(() => {
      if (videoFetch) markVideoAbsent(withDefaultPreviewDomain(videoFetch))
    }, VIDEO_CHECK_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [hoverActive, videoPhase, videoFetch])

  useEffect(() => {
    if (
      !hoverActive ||
      availability !== 'available' ||
      videoPhase !== 'loading-media'
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      setShowVideoLayer(false)
      setVideoPhase('failed')
    }, VIDEO_LOAD_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [hoverActive, videoPhase, playableVideoSrc, availability])

  const showChecking =
    hoverActive &&
    videoPreviews &&
    !hoverConfirmedAbsent &&
    !effectiveVideoUrl &&
    videoPhase === 'fetching-url'

  const showSpinner =
    hoverActive &&
    videoPreviews &&
    availability === 'available' &&
    videoPhase === 'loading-media' &&
    !showVideoLayer

  const showVideoBadge =
    videoPreviews && availability === 'available' && !showVideoLayer && !showSpinner

  if ((failed || (unavailable && !candidates.length)) && !paintedSrc) {
    return (
      <div className={`${className} placeholder preview-empty`}>
        <span className="preview-empty-icon" aria-hidden>🖼</span>
        <span className="preview-empty-label">{t('previewThumb.imageUnavailable')}</span>
      </div>
    )
  }

  // Waiting for API (no URL yet, or cache URLs died and parent is refetching).
  if ((!(load || hasRequested) || !candidates.length || awaitingRemote) && !paintedSrc) {
    return (
      <div
        className={`${className} placeholder preview-thumb-shell preview-thumb-awaiting`}
        aria-busy="true"
        aria-label={t('previewThumb.imageLoadingRemote')}
      >
        <span className="preview-thumb-shimmer is-remote" aria-hidden ref={pauseOffscreen} />
      </div>
    )
  }

  const src = activeSrc
  const showImageShimmer = !paintedSrc && shimmerVisible
  const displayedSources = [...new Set([paintedSrc, src].filter(Boolean))]

  const tryPlayVideo = () => {
    const el = videoRef.current
    if (!el || !hoverActive) return
    void el.play().then(() => {
      setShowVideoLayer(true)
      setVideoPhase('playing')
    }).catch(() => {
      setShowVideoLayer(false)
      setVideoPhase('failed')
    })
  }

  return (
    <div
      className="preview-thumb-shell"
      title=""
      onMouseEnter={() => setPointerInside(true)}
      onMouseLeave={() => setPointerInside(false)}
      aria-busy={!paintedSrc || undefined}
    >
      {showImageShimmer ? (
        <span
          className={`preview-thumb-shimmer${remoteShimmerUntilPaint ? ' is-remote' : ''}${imageLoaded ? ' is-fading' : ''}`}
          aria-hidden
          ref={pauseOffscreen}
          onTransitionEnd={(e) => {
            if (e.propertyName !== 'opacity') return
            if (imageLoaded) setShimmerVisible(false)
          }}
        />
      ) : null}
      {displayedSources.map((candidate) => <img
        key={candidate}
        ref={candidate === src ? imgRef : undefined}
        src={toCachedPreviewSrc(candidate)}
        alt=""
        className={`${className}${showVideoLayer ? ' preview-thumb-img-hidden' : ''}${candidate !== paintedSrc ? ' preview-thumb-img-loading' : ''}`}
        style={paintedSrc && candidate !== paintedSrc ? { position: 'absolute', inset: 0 } : undefined}
        loading={loading}
        decoding="async"
        onLoad={(e) => { if (candidate === src) revealLoadedImage(e.currentTarget, candidate) }}
        onError={() => {
          if (candidate !== src) return
          setImageLoaded(false)
          setShimmerVisible(true)
          // The next source of the current list that has not failed for it, after the failed one first, then
          // before it. A pending error of a source the previous list shares (its last source here) must not read as
          // "all failed" while the new list's earlier sources are untried (that would drop a good gallery slide).
          const key = candidates.join('|')
          if (failedSrcsRef.current.key !== key) failedSrcsRef.current = { key, failed: new Set() }
          const failedSrcs = failedSrcsRef.current.failed
          failedSrcs.add(candidate)
          const at = candidates.indexOf(candidate)
          const untried =
            candidates.slice(at + 1).find((c) => !failedSrcs.has(c)) ??
            candidates.slice(0, Math.max(at, 0)).find((c) => !failedSrcs.has(c))
          if (untried) {
            setActiveSrc(untried)
            return
          }
          // Prefer API refetch shimmer over a flash of "No image".
          if (onAllFailedRef.current) {
            setAwaitingRemote(true)
            setRemoteShimmerUntilPaint(true)
            setFailed(false)
            onAllFailedRef.current()
          } else {
            setFailed(true)
          }
          onError?.()
        }}
      />)}
      {videoPreviews && effectiveVideoUrl && playableVideoSrc ? (
        <video
          ref={videoRef}
          className={`${className} preview-thumb-video${showVideoLayer ? ' is-visible' : ''}`}
          src={playableVideoSrc}
          muted
          loop
          playsInline
          preload={hoverActive ? 'auto' : 'metadata'}
          aria-hidden
          onLoadedData={() => {
            if (hoverActive) tryPlayVideo()
          }}
          onCanPlay={() => {
            if (hoverActive) tryPlayVideo()
          }}
          onPlaying={() => {
            if (hoverActive) {
              setShowVideoLayer(true)
              setVideoPhase('playing')
            }
          }}
          onError={() => {
            setShowVideoLayer(false)
            setVideoPhase('failed')
          }}
        />
      ) : null}
      {showVideoBadge ? (
        <span className="preview-thumb-video-badge" aria-hidden>
          ▶
        </span>
      ) : null}
      {showChecking ? (
        <span className="preview-thumb-video-checking" aria-live="polite">
          {t('previewThumb.videoChecking')}
        </span>
      ) : null}
      {showSpinner ? (
        <span
          className="preview-thumb-video-spinner"
          aria-label={t('previewThumb.videoLoading')}
        />
      ) : null}
    </div>
  )
}
