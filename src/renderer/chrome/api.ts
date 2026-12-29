interface PanelApi {
  call(method: string, ...args: unknown[]): Promise<unknown>;
  on(listener: (channel: string, data: unknown) => void): void;
}

const api = (window as unknown as { nova: PanelApi }).nova;

export const call = <T = void>(method: string, ...args: unknown[]): Promise<T> =>
  api.call(method, ...args) as Promise<T>;
export const command = (name: string, arg?: number): void => void call('command', name, arg);
export const listen = (listener: (channel: string, data: unknown) => void): void => api.on(listener);
