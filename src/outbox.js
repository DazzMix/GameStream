// Ограниченная очередь исходящих P2P-сообщений: размер учитывается до завершения отправки.
export const MAX_CHAT_QUEUE = 16 * 1024 * 1024;
export const MAX_CHAT_PACKET = 4 * 1024 * 1024;

export const payloadBytes = (data) => {
  const json = JSON.stringify(data);
  if (json === undefined) throw new Error('сообщение нельзя сериализовать');
  return new TextEncoder().encode(json).byteLength;
};

export function createOutbox(limit = MAX_CHAT_QUEUE) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('некорректный лимит очереди');
  let pending = 0;
  return {
    send(action, data) {
      const size = payloadBytes(data);
      if (size > limit - pending) throw new Error('очередь отправки переполнена, дождитесь доставки предыдущих сообщений');
      pending += size;
      return Promise.resolve().then(() => action.send(data)).finally(() => { pending -= size; });
    },
    get pendingBytes() { return pending; },
  };
}
