import React, { useEffect, useRef } from 'react';
import { VideoRTC } from '../vendor/video-rtc.js';

// רכיב הנגן של go2rtc (WebRTC עם נפילה ל-MSE), נרשם פעם אחת
if (!customElements.get('video-stream')) {
  class VideoStream extends VideoRTC {
    oninit() {
      super.oninit();
      this.video.muted = true;
      this.video.autoplay = true;
    }
  }
  customElements.define('video-stream', VideoStream);
}

/**
 * מנגן זרם דרך ה-WebSocket המאובטח של השרת.
 * @param {{ stream: string, mode?: string, controls?: boolean, onVideo?: (v: HTMLVideoElement) => void }} props
 */
export default function VideoPlayer({ stream, mode = 'webrtc,mse', controls = false, onVideo }) {
  const host = useRef(null);
  useEffect(() => {
    if (!stream) return undefined;
    const el = document.createElement('video-stream');
    el.mode = mode;
    el.media = 'video,audio';
    el.pcConfig = { bundlePolicy: 'max-bundle', iceServers: [], sdpSemantics: 'unified-plan' }; // רשת מקומית בלבד
    host.current.appendChild(el);
    el.video.controls = controls;
    onVideo?.(el.video);
    el.src = `/api/live/ws?stream=${encodeURIComponent(stream)}`;
    return () => {
      el.remove();
      // סגירה מיידית של החיבור (במקום אחרי 5 שניות)
      clearTimeout(el.disconnectTID);
      el.disconnectTID = 0;
      el.ondisconnect?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream, mode, controls]);
  return <div ref={host} style={{ width: '100%', height: '100%' }} />;
}
