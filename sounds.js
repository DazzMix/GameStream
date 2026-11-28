// Звуки чата: синтезируются на месте, без файлов
import { applyTo, onOutputChange } from './voice.js';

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
  try {
    if (!context) { context = new AudioContext(); toOutput(); }
    context.resume();
    for (const note of notes) tone(...note);
  } catch (e) { console.debug(e.message); }
}

// входящее: два восходящих «колокольчика»
export const received = () => play([[660, 0, 0.16, 0.18, 'sine'], [990, 0.11, 0.24, 0.18, 'sine']]);
// отправленное: один короткий тихий щелчок пониже
export const sent = () => play([[420, 0, 0.09, 0.12, 'triangle']]);
