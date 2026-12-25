import { useEffect, useRef, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import { MaximizeButton } from './MaximizeButton'
import { IconClose, IconOpenExternal } from '../components/icons'
import { Handle, NodeResizer, Position, useReactFlow, type NodeProps } from '@xyflow/react'
import { NODE_MIN_SIZES } from '../lib/nodeSizing'
import type { CanvasNode } from '../state/workspace'
import { httpUrl } from './webUrl'
import { useDiscardWhenHidden, webviewAudible, type AudibleWebview } from './useDiscardWhenHidden'
import { DiscardedPlate } from './DiscardedPlate'
import { reloadWebview, type ReloadableWebview } from './webviewReload'
import { describeLoadFailure, isReportableFailure, type WebviewLoadFailure } from './webviewError'
import { WebviewErrorPlate } from './WebviewErrorPlate'
import { WebviewLoadingBar } from './WebviewLoadingBar'
import { useWebviewKeepAlive } from '../state/webviewKeepAlive'
import { WebviewZoomControls } from '../components/WebviewZoomControls'
import type { ZoomableWebview } from '@shared/webview-zoom'
import { ContentGuardHost } from './useContentGuard'

/**
 * A web view node. When `data.url` is set it loads that live URL; otherwise it serves the
 * local html at `data.filePath` over the `nt-media://` protocol (allowlisted on mount via
 * `media.allow`). Rendered in an Electron `<webview>` kept locked down (no `nodeintegration`).
 * The frame/header mirror {@link VideoNode}/EditorNode for consistent drag/resize/close behavior.
 */
export default function WebNode({ id, data, selected }: NodeProps<CanvasNode>) {
  const { deleteElements } = useReactFlow()
  const [src, setSrc] = useState('')
  /** We never got as far as handing the guest a source: an unusable scheme, or a media grant that
   *  was refused. Distinct from `failure`, which is a page that was attempted and did not load. */
  const [error, setError] = useState('')
  const [failure, setFailure] = useState<WebviewLoadFailure | null>(null)
  const [loading, setLoading] = useState(false)
  const url = (data.url as string) ?? ''
  const filePath = (data.filePath as string) ?? ''
  const title = (data.title as string) || url || filePath.split('/').pop() || 'web'
  const rootRef = useRef<HTMLDivElement | null>(null)
  /** The guest, for the audible check only — a local html page can hold a playing <video>. */
  const wvRef = useRef<(AudibleWebview & ReloadableWebview & ZoomableWebview) | null>(null)
  // Memory saver — the same shared hook {@link BrowserSurface} uses: hidden long enough, the
  // <webview> is unmounted (its Chromium process exits) and rebuilt on reveal. `revive` is what
  // re-runs the source effect below, so the `nt-media://` grant is re-issued for a local file
  // exactly as it was at mount. `srcRef` mirrors `src` for the hook's fire-time content check.
  const [discarded, setDiscarded] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [revive, setRevive] = useState(0)
  const srcRef = useRef('')
  /** The media grant being in flight — the only await between mount and a usable src (a live URL
   *  is resolved synchronously). Discarding mid-grant would drop the answer to a request already
   *  made. */
  const grantingRef = useRef(false)
  /** The guest's own navigation, mirrored for the same fire-time read: the hook asks from a
   *  callback that must not force the observer to be re-created. */
  const loadingRef = useRef(false)

  useEffect(() => {
    let alive = true
    // `settled` ends the restore plate (see `restoring`): the source effect has produced an
    // outcome — a src, an error, or nothing to load at all. Without the last case a node whose
    // url/filePath vanished while it was hidden would sit under the plate forever.
    const settled = (): void => {
      if (alive) setRestoring(false)
    }
    if (url) {
      const safe = httpUrl(url)
      if (safe) {
        setSrc(safe)
        srcRef.current = safe
      } else {
        setError('Unsupported URL scheme — only http/https')
      }
      settled()
    } else if (filePath) {
      grantingRef.current = true
      window.nodeTerminal.media
        .allow(filePath)
        .then((mediaUrl) => {
          grantingRef.current = false
          if (alive) {
            setSrc(mediaUrl)
            srcRef.current = mediaUrl
          }
          settled()
        })
        .catch(() => {
          grantingRef.current = false
          if (alive) setError('Couldn’t load this page.')
          settled()
        })
    } else {
      settled()
    }
    return () => {
      alive = false
    }
  }, [url, filePath, revive])

  // One definition of "there is a guest right now", read by both the reload button and the body:
  // the button must appear exactly when there is something to reload, and a second copy of the
  // condition is what would let those two drift.
  const live = !!src && !discarded && !restoring

  // The guest's own load lifecycle. Without it a node whose page refuses the connection sits on
  // Chromium's error page behind our chrome, saying nothing the node can act on. `live` is the dep
  // because that is exactly when the element mounts and unmounts; a src change reuses it.
  useEffect(() => {
    const wv = wvRef.current as unknown as (EventTarget & { addEventListener: HTMLElement['addEventListener'] }) | null
    if (!wv || !live) return
    const onStart = (): void => {
      loadingRef.current = true
      setLoading(true)
      // A new attempt is the only thing that clears the plate — see BrowserSurface's `onStart`.
      setFailure(null)
    }
    const onStop = (): void => {
      loadingRef.current = false
      setLoading(false)
    }
    const onFail = (e: Event): void => {
      const ev = e as unknown as {
        isMainFrame: boolean
        errorCode: number
        errorDescription: string
        validatedURL?: string
      }
      if (isReportableFailure(ev.isMainFrame, ev.errorCode)) {
        setFailure(describeLoadFailure(ev.errorCode, ev.errorDescription, ev.validatedURL || srcRef.current))
      }
    }
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('did-fail-load', onFail)
    return () => {
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('did-fail-load', onFail)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])

  useDiscardWhenHidden(rootRef, {
    isLoading: () => grantingRef.current || loadingRef.current,
    isAudible: () => webviewAudible(wvRef.current),
    hasContent: () => !!srcRef.current,
    onDiscard: () => {
      setDiscarded(true)
      setSrc('')
      srcRef.current = ''
      // The failure belonged to the page we just released; the restore raises its own if it fails.
      setFailure(null)
      loadingRef.current = false
      setLoading(false)
      // A background keep-alive GHOST (data.ghost — lib/webviewKeepAlive.ts) whose guest is gone
      // is a husk holding a pool slot: end its entry, which unmounts this whole node. An active
      // node keeps the plate-and-restore behavior unchanged.
      if (data.ghost === true) useWebviewKeepAlive.getState().drop(id)
    },
    onRestore: () => {
      setDiscarded(false)
      // Hold the plate until the source effect has re-run to an outcome. A local file's grant is a
      // round-trip to main, and without this the node flashes "No source" for the whole of it.
      setRestoring(true)
      setError('')
      setFailure(null)
      setRevive((n) => n + 1)
    }
  })

  return (
    <>
    <div
      ref={rootRef}
      className={`term-node web-node${selected ? ' selected' : ''}`}
      style={{ borderTopColor: data.color }}
    >
      {/* Paint only: the old resize box in its old place (see .nt-resize-ghost in styles.css). */}
      <NodeResizer isVisible={selected} color={data.color} lineClassName="nt-resize-ghost" handleClassName="nt-resize-ghost" />
      {/* Invisible target handle so a rope from the agent node that opened this can attach. */}
      <Handle
        id="flow-in"
        type="target"
        position={Position.Top}
        isConnectable={false}
        style={{ opacity: 0, pointerEvents: 'none', top: 0 }}
      />

      <div className="term-node__header">
        <span className="term-node__title-text" title={url || filePath}>
          {title}
        </span>
        <span className="term-node__spacer" />
        {live && <WebviewZoomControls target={wvRef} />}
        {live && (
          <button
            className="term-node__close"
            title="Reload (Shift to bypass the cache)"
            onClick={(e) => reloadWebview(wvRef.current, e.shiftKey)}
          >
            ⟳
          </button>
        )}
        {url && (
          <Tooltip label="Open in browser">
            <button
              className="term-node__external"
              aria-label="Open in browser"
              onClick={() => {
                const safe = httpUrl(url)
                if (safe) window.nodeTerminal.shell.openExternal(safe)
              }}
            >
              <IconOpenExternal />
            </button>
          </Tooltip>
        )}
        <MaximizeButton id={id} maximized={!!data.premaxRect} />
        <Tooltip label="Close">
          <button
            className="term-node__close"
            aria-label="Close"
            onClick={() => deleteElements({ nodes: [{ id }] })}
          >
            <IconClose />
          </button>
        </Tooltip>
      </div>

      <ContentGuardHost className="editor-node__body">
        <div className="editor-node__image nodrag nowheel">
          {discarded || restoring ? (
            <DiscardedPlate restoring={restoring} />
          ) : live ? (
            <>
              {/* eslint-disable-next-line react/no-unknown-property */}
              <webview
                ref={(el) => {
                  wvRef.current = el as unknown as (AudibleWebview & ReloadableWebview & ZoomableWebview) | null
                }}
                src={src}
                style={{ width: '100%', height: '100%' }}
              />
              {failure && (
                <WebviewErrorPlate failure={failure} onRetry={() => reloadWebview(wvRef.current, false)} />
              )}
              {loading && <WebviewLoadingBar />}
            </>
          ) : (
            <span className="editor-node__loading">{error || 'No source'}</span>
          )}
        </div>
      </ContentGuardHost>
    </div>
    {/* Sibling of the root, not a child: under Liquid Glass the root has a backdrop-filter,
        which makes it the containing block for these absolute edges, so they were clipped and
        covered (only the top edge stayed grabbable). Out here they sit on the node wrapper.
        AFTER the root, never before it: focus mode reparents the root out of this wrapper, and
        React inserting a control "before the root" would then throw NotFoundError. */}
    <NodeResizer minWidth={NODE_MIN_SIZES.web.width} minHeight={NODE_MIN_SIZES.web.height} isVisible={selected} color={data.color} />
    </>
  )
}
