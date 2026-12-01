import type { EventChannel, EventMap, InvokeChannel, InvokeMap, IpcResult } from '@efpat/shared'

type ReqArgs<C extends InvokeChannel> = InvokeMap[C]['req'] extends void ? [] : [InvokeMap[C]['req']]

export class IpcError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** Типизированный вызов main: разворачивает конверт {ok, value}. */
export async function invoke<C extends InvokeChannel>(channel: C, ...args: ReqArgs<C>): Promise<InvokeMap[C]['res']> {
  const res = (await window.efpat.invoke(channel, args[0])) as IpcResult<InvokeMap[C]['res']>
  if (!res.ok) throw new IpcError(res.error.code, res.error.message)
  return res.value
}

export function onEvent<C extends EventChannel>(channel: C, listener: (payload: EventMap[C]) => void): () => void {
  return window.efpat.on(channel, listener as (p: unknown) => void)
}
