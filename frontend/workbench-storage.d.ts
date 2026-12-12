// 供 vue-tsc 读取的分片存储层类型声明；运行时由 Vite 直接加载同名 .js。
export declare const SHARD_ITEMS = 400
export declare const SHARD_BYTES: number

export declare function chunkValue<T>(value: T): unknown[]

export declare function readStoreValue(key: string): unknown

export declare function readStoreValueAsync(key: string): Promise<unknown>

export declare function writeStoreValue(key: string, value: unknown): void

export declare function writeStoreValueAsync(key: string, value: unknown): Promise<void>

export declare function logicalWorkbenchKeys(prefix: string): string[]

export declare function yieldToBrowser(): Promise<void>
