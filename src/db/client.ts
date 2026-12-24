/** 主线程数据库客户端：把事务步骤发给 Worker，UI 不接触 SQLite。 */

import type { Bind, SqlExecutor, Step, StepResult } from './executor';
import type { ImportSummary } from './worker';

export type Slot = 'a' | 'b';

export interface DbStatus {
  slot: Slot;
  applicationId: string | null;
  datasetId: string | null;
  schemaVersion: number;
  revision: number;
  createdAt: string | null;
  updatedAt: string | null;
  appVersion: string;
  fileNames: string[];
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

class DbClient implements SqlExecutor {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private initPromise: Promise<DbStatus> | null = null;
  private initSlot: Slot | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'doujin-pos-db'
    });
    worker.onmessage = (ev: MessageEvent) => {
      const { id, ok, result, error } = ev.data ?? {};
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error ?? '数据库操作失败'));
    };
    worker.onerror = (ev) => {
      const err = new Error(`数据库 Worker 出错：${ev.message}`);
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
      worker.terminate();
      if (this.worker === worker) this.worker = null;
      this.initPromise = null;
      this.initSlot = null;
    };
    this.worker = worker;
    return worker;
  }

  private call<T>(cmd: string, payload: Record<string, unknown> = {}): Promise<T> {
    const worker = this.ensureWorker();
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ id, cmd, ...payload });
    });
  }

  /** 先加载运行文件。此时还没有打开营业数据，网络失败时可以安全重试。 */
  async prepare(): Promise<void> {
    try {
      await this.call<void>('prepare');
    } catch (err) {
      this.reset();
      throw err;
    }
  }

  init(slot: Slot): Promise<DbStatus> {
    if (!this.initPromise || this.initSlot !== slot) {
      this.initSlot = slot;
      this.initPromise = this.call<DbStatus>('init', { slot }).catch((err) => {
        this.initPromise = null;
        this.initSlot = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  status(): Promise<DbStatus> {
    return this.call<DbStatus>('status');
  }

  tx(steps: Step[]): Promise<StepResult[]> {
    return this.call<StepResult[]>('tx', { steps });
  }

  read<T = Record<string, unknown>>(sql: string, params?: Bind[]): Promise<T[]> {
    return this.call<Record<string, unknown>[]>('read', { sql, params }).then((r) => r as unknown as T[]);
  }

  async readOne<T = Record<string, unknown>>(sql: string, params?: Bind[]): Promise<T | null> {
    const rows = await this.read<T>(sql, params);
    return rows[0] ?? null;
  }

  exportDb(): Promise<{ bytes: Uint8Array; slot: Slot }> {
    return this.call<{ bytes: Uint8Array; slot: Slot }>('export');
  }

  importStage(bytes: Uint8Array): Promise<ImportSummary> {
    return this.call<ImportSummary>('importStage', { bytes });
  }

  /** 在非活动槽位建一个全新的空库，等 importCommit 切过去。 */
  newStage(): Promise<ImportSummary> {
    return this.call<ImportSummary>('newStage');
  }

  async importCommit(stageId: number): Promise<{ slot: Slot; status: DbStatus }> {
    const result = await this.call<{ slot: Slot; status: DbStatus }>('importCommit', { stageId });
    // Worker 已切换文件，同时更新缓存。失败回退时 init(原文件) 才会真的重新打开。
    this.initSlot = result.slot;
    this.initPromise = Promise.resolve(result.status);
    return result;
  }

  reset() {
    this.initPromise = null;
    this.initSlot = null;
    const err = new Error('数据库连接已重置');
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

export const db = new DbClient();
