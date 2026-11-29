// Сводка по соединению для подписи под видео
const previous = new Map();
// последние числа по каждому соединению (для оверлея)
export const numbers = new Map();

// source — отправитель или получатель текущей видеодорожки
export async function describe(source, direction, key) {
  if (!source) return '';
  const report = await source.getStats();
  const byId = new Map([...report.values()].map((s) => [s.id, s]));
  const type = direction === 'out' ? 'outbound-rtp' : 'inbound-rtp';
  const rtp = [...byId.values()].find((s) => s.type === type && s.kind === 'video' && s.frameWidth);
  if (!rtp) return '';
  const bytes = direction === 'out' ? rtp.bytesSent : rtp.bytesReceived;
  const last = previous.get(key);
  previous.set(key, { bytes, time: rtp.timestamp });
  const mbps = last && rtp.timestamp > last.time ? Math.max(0, (bytes - last.bytes) * 8 / (rtp.timestamp - last.time) / 1000) : 0;
  numbers.set(key, { mbps, fps: Math.round(rtp.framesPerSecond || 0), rtt: null, limited: !!{ cpu: 1, bandwidth: 1 }[rtp.qualityLimitationReason] });
  const parts = [`${rtp.frameWidth}×${rtp.frameHeight}`, `${Math.round(rtp.framesPerSecond || 0)} FPS`, `${mbps.toFixed(1)} Мбит/с`];
  const codec = byId.get(rtp.codecId)?.mimeType;
  if (codec) parts.push(codec.split('/')[1]);
  const transport = byId.get(rtp.transportId);
  const pair = byId.get(transport?.selectedCandidatePairId);
  if (pair) {
    const relay = [pair.localCandidateId, pair.remoteCandidateId].some((id) => byId.get(id)?.candidateType === 'relay');
    parts.push(relay ? 'через ретранслятор' : 'напрямую');
    if (pair.currentRoundTripTime != null) { numbers.get(key).rtt = Math.round(pair.currentRoundTripTime * 1000); parts.push(`пинг ${numbers.get(key).rtt} мс`); }
  }
  if (direction === 'out') {
    if (rtp.powerEfficientEncoder != null) parts.push(rtp.powerEfficientEncoder ? 'кодирует видеокарта' : 'кодирует процессор');
    else if (rtp.encoderImplementation) parts.push('кодировщик ' + rtp.encoderImplementation);
    const why = { cpu: 'не хватает процессора', bandwidth: 'не хватает сети' }[rtp.qualityLimitationReason];
    if (why) parts.push('⚠ ' + why);
  } else if (rtp.packetsLost > 0) {
    parts.push(`потери ${(100 * rtp.packetsLost / (rtp.packetsLost + rtp.packetsReceived)).toFixed(1)}%`);
  }
  return parts.join(' · ');
}
