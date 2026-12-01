/// <reference types="vite/client" />

interface EfpatApi {
  invoke<T = unknown>(channel: string, req?: unknown): Promise<T>
  on(channel: string, listener: (payload: unknown) => void): () => void
}

interface Window {
  efpat: EfpatApi
}
