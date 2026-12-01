// Настройки WebRTC: порядок кодеков, быстрый разгон битрейта, стереозвук
export const settings = () => JSON.parse(JSON.stringify(current));
export const current = { height: 1080, fps: 60, mbps: 12, total: 0, codec: 'auto', priority: 'balanced',
  audio: 'auto', audioKbps: 192, buffer: 0, cursor: 'show' };

const MIME = { h264: 'video/H264', vp9: 'video/VP9', vp8: 'video/VP8', av1: 'video/AV1' };

const codecKey = (c) => `${c.mimeType};${c.sdpFmtpLine || ''}`.toLowerCase();
let efficient = new Set();

// какие кодеки компьютер кодирует видеокартой, а не процессором
export async function probeEncoders() {
  const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs || [];
  const height = current.height || 1080;
  const found = new Set();
  await Promise.all(codecs.filter((c) => /h264|vp9|vp8|av1/i.test(c.mimeType)).map(async (c) => {
    try {
      const info = await navigator.mediaCapabilities.encodingInfo({ type: 'webrtc', video: {
        contentType: c.sdpFmtpLine ? `${c.mimeType};${c.sdpFmtpLine}` : c.mimeType,
        width: Math.round(height * 16 / 9), height, framerate: current.fps, bitrate: current.mbps * 1e6 } });
      if (info.supported && info.powerEfficient) found.add(codecKey(c));
    } catch (e) { console.debug(e.message); }
  }));
  efficient = found;
  return found;
}

export function codecOrder(codecs, choice, hardware = efficient) {
  // «авто»: сначала то, что кодирует видеокарта (H264, затем AV1), потом обычный H264
  const mime = (c) => c.mimeType.toLowerCase();
  const wanted = (MIME[choice] || MIME.h264).toLowerCase();
  const rank = (c) => {
    const hw = hardware.has(codecKey(c));
    if (choice === 'auto' && hw && mime(c) === 'video/av1') return 1;
    if (mime(c) !== wanted) return 5;
    if (hw) return 0;
    return /profile-level-id=64/i.test(c.sdpFmtpLine || '') ? 2 : 3;
  };
  return [...codecs].sort((a, b) => rank(a) - rank(b));
}

export function tuneSdp(sdp, { mbps, audioKbps }) {
  const start = Math.round(Math.min(mbps * 600, 6000));
  // нижняя граница не даёт оценке канала свалиться до ~1 Мбит/с из-за единичных потерь
  const floor = Math.round(Math.min(mbps * 200, 3000));
  return sdp.split(/(?=^m=)/m).map((section) => {
    const kind = section.startsWith('m=video') ? 'video' : section.startsWith('m=audio') ? 'audio' : null;
    if (!kind) return section;
    const names = kind === 'video' ? /^(H264|VP8|VP9|AV1|H265)$/i : /^opus$/i;
    const extra = kind === 'video' ? `x-google-start-bitrate=${start};x-google-min-bitrate=${floor}`
      : `stereo=1;sprop-stereo=1;maxaveragebitrate=${audioKbps * 1000}`;
    for (const [, pt, name] of section.matchAll(/^a=rtpmap:(\d+) ([\w-]+)\//gm)) {
      if (!names.test(name)) continue;
      const fmtp = new RegExp(`^a=fmtp:${pt} ([^\\r\\n]*)`, 'm');
      if (fmtp.test(section)) {
        section = section.replace(fmtp, (line, params) => {
          const keep = params.split(';').filter((p) => !/^\s*(x-google-start-bitrate|x-google-min-bitrate|stereo|sprop-stereo|maxaveragebitrate)=/.test(p));
          return `a=fmtp:${pt} ${[...keep, extra].join(';')}`;
        });
      } else {
        section = section.replace(new RegExp(`^(a=rtpmap:${pt} [^\\r\\n]*)(\\r?\\n)`, 'm'), `$1$2a=fmtp:${pt} ${extra}$2`);
      }
    }
    return section;
  }).join('');
}

export class TunedPeerConnection extends RTCPeerConnection {
  addTrack(track, ...streams) {
    const sender = super.addTrack(track, ...streams);
    if (track.kind === 'video') {
      try {
        const caps = RTCRtpReceiver.getCapabilities('video')?.codecs;
        const transceiver = this.getTransceivers().find((t) => t.sender === sender);
        if (caps && transceiver) transceiver.setCodecPreferences(codecOrder(caps, current.codec));
      } catch (e) { console.warn('кодек:', e.message); }
    }
    return sender;
  }

  setRemoteDescription(desc) {
    if (!desc?.sdp) return super.setRemoteDescription(desc);
    return super.setRemoteDescription({ type: desc.type, sdp: tuneSdp(desc.sdp, current) })
      .catch(() => super.setRemoteDescription(desc));
  }
}
