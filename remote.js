// Remote-control permissions and strict input-packet validation.
export const CONTROL_TYPES = ['keyboard', 'mouse', 'gamepad'];

export function controlPermissions(value) {
  const source = value && typeof value === 'object' ? value : {};
  return Object.fromEntries(CONTROL_TYPES.map((name) => [name, source[name] === true]));
}

const fixedKeys = {
  Backspace: 0x08, Tab: 0x09, Enter: 0x0d, Pause: 0x13, CapsLock: 0x14, Escape: 0x1b,
  Space: 0x20, PageUp: 0x21, PageDown: 0x22, End: 0x23, Home: 0x24,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
  Insert: 0x2d, Delete: 0x2e, NumpadEnter: 0x0d, NumLock: 0x90, ScrollLock: 0x91, PrintScreen: 0x2c,
  ShiftLeft: 0xa0, ShiftRight: 0xa1,
  ControlLeft: 0xa2, ControlRight: 0xa3, AltLeft: 0xa4, AltRight: 0xa5,
  NumpadMultiply: 0x6a, NumpadAdd: 0x6b, NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e, NumpadDivide: 0x6f,
  Semicolon: 0xba, Equal: 0xbb, Comma: 0xbc, Minus: 0xbd, Period: 0xbe,
  Slash: 0xbf, Backquote: 0xc0, BracketLeft: 0xdb, Backslash: 0xdc,
  BracketRight: 0xdd, Quote: 0xde,
};

export function keyCodeToVk(code) {
  if (typeof code !== 'string') return 0;
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^Numpad[0-9]$/.test(code)) return 0x60 + Number(code.slice(6));
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return 0x6f + Number(code.slice(1));
  return fixedKeys[code] || 0;
}

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Returns a clean packet or null. The host repeats this validation before SendInput.
export function validateRemoteInput(message) {
  if (!message || typeof message !== 'object') return null;
  switch (message.t) {
    case 'reset':
      return { t: 'reset' };
    case 'key':
      if (!Number.isInteger(message.vk) || message.vk < 1 || message.vk > 0xff ||
          [0x5b, 0x5c, 0x5d].includes(message.vk) || typeof message.down !== 'boolean') return null;
      return { t: 'key', vk: message.vk, down: message.down };
    case 'move':
      if (!finite(message.dx) || !finite(message.dy)) return null;
      return { t: 'move', dx: Math.round(clamp(message.dx, -1000, 1000)), dy: Math.round(clamp(message.dy, -1000, 1000)) };
    case 'button':
      if (!Number.isInteger(message.button) || message.button < 0 || message.button > 4 || typeof message.down !== 'boolean') return null;
      return { t: 'button', button: message.button, down: message.down };
    case 'abs':
      // абсолютное положение курсора: доли от видимой картинки (0..1)
      if (!finite(message.x) || !finite(message.y)) return null;
      return { t: 'abs', x: clamp(message.x, 0, 1), y: clamp(message.y, 0, 1) };
    case 'wheel':
      if (!finite(message.delta)) return null;
      return { t: 'wheel', delta: Math.round(clamp(message.delta, -1200, 1200)) };
    case 'gamepad': {
      if (!Array.isArray(message.buttons) || message.buttons.length !== 17 ||
          !Array.isArray(message.axes) || message.axes.length !== 4 ||
          !message.buttons.every(finite) || !message.axes.every(finite)) return null;
      return {
        t: 'gamepad',
        buttons: message.buttons.map((v) => clamp(v, 0, 1)),
        axes: message.axes.map((v) => clamp(v, -1, 1)),
      };
    }
    default:
      return null;
  }
}
