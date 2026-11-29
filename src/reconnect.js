// Политика переподключения, не зависящая от браузера и WebRTC.
export const reconnectDelay = (attempt, base = 1000, max = 30000) =>
  Math.min(max, base * 2 ** Math.max(0, Number(attempt) || 0));

export const canReconnect = ({ configured, online, busy }) =>
  configured === true && online === true && busy !== true;

export const leaveWithTimeout = async (room, timeout = 3000) => {
  if (!room?.leave) return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => room.leave()),
      new Promise((resolve) => { timer = setTimeout(resolve, timeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
