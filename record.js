// Запись собственной трансляции в файл (только в приложении)
let recorder = null, queue = Promise.resolve(), part = 0;

export const isRecording = () => !!recorder;

function pickFormat() {
  const list = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  const mime = list.find((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) throw new Error('запись не поддерживается');
  return { mime, ext: mime.startsWith('video/mp4') ? 'mp4' : 'webm' };
}

// возвращает путь к файлу
export async function startRecording(stream) {
  if (recorder) return null;
  const { mime, ext } = pickFormat();
  const file = await window.desktop.recOpen(ext);
  const r = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 10e6, audioBitsPerSecond: 192e3 });
  queue = Promise.resolve();
  // куски пишутся строго по очереди
  r.ondataavailable = (e) => {
    if (!e.data.size) return;
    queue = queue.then(async () => window.desktop.recWrite(await e.data.arrayBuffer())).catch(console.warn);
  };
  r.start(2000);
  recorder = r;
  part = 0;
  return file;
}

export async function stopRecording() {
  const r = recorder;
  if (!r) return;
  recorder = null;
  await new Promise((resolve) => { r.onstop = resolve; if (r.state !== 'inactive') r.stop(); else resolve(); });
  await queue;
  await window.desktop.recClose();
}

// при смене окна набор дорожек меняется, и запись приходится продолжить новым файлом
export async function continueRecording(stream) {
  if (!recorder) return null;
  await stopRecording();
  part++;
  return startRecording(stream);
}
