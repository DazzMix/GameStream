// Звуки чата: синтезируются на месте, без файлов
import { applyTo, onOutputChange } from './voice.js';

// настройки звуков чата (меняются в «Настройках»)
export const options = { incoming: true, outgoing: true, volume: 1 };

let context = null;
const toOutput = () => applyTo(context);
onOutputChange(toOutput);

function tone(frequency, start, length, volume, type) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const at = context.currentTime + start;
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(volume, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.001, at + length);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(at);
  oscillator.stop(at + length);
}

function play(notes) {
  if (!options.volume) return;
  try {
    if (!context) { context = new AudioContext(); toOutput(); }
    context.resume();
    for (const [f, start, length, volume, type] of notes) tone(f, start, length, volume * options.volume, type);
  } catch (e) { console.debug(e.message); }
}

// входящее: два восходящих «колокольчика»
export const received = () => options.incoming && play([[660, 0, 0.16, 0.18, 'sine'], [990, 0.11, 0.24, 0.18, 'sine']]);
// отправленное: один короткий тихий щелчок пониже
export const sent = () => options.outgoing && play([[420, 0, 0.09, 0.12, 'triangle']]);
// пробный звук при смене настроек: играет всегда, даже если входящие выключены
export const preview = () => play([[660, 0, 0.16, 0.18, 'sine'], [990, 0.11, 0.24, 0.18, 'sine']]);
